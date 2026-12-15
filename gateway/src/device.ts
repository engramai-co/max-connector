/**
 * OAuth device authorization (RFC 8628) for linking Trading Max to an account. Trading Max
 * asks for a code, opens the page with it, and polls until the user confirms there.
 */
import {
  createDeviceCode,
  decideDeviceCode,
  deviceCodeByHash,
  deviceCodeByUserCode,
  linkedMachine,
  linkMachine,
  machineByCredential,
  markPolled,
  revokeMachine,
} from "./accounts";
import { bearer } from "./auth";
import type { Env } from "./env";
import { sessionAccount } from "./session";
import { escape, formatDate, h, page, status, stepButton, t, type Lang } from "./ui";
import { base64url, clean, fields, json, randomBytes, sameOrigin, sha256Hex } from "./util";

export const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const CLIENTS = new Set(["trading-max", "max-connector"]);
const EXPIRES_IN = 600;
const INTERVAL = 5;
/** RFC 8628 §6.1: consonants only, so codes spell no words and are easy to read out. */
const ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";

function userCode(): string {
  // Rejection sampling on five random bits keeps every letter equally likely.
  let letters = "";
  while (letters.length < 8) {
    for (const byte of randomBytes(16)) {
      const value = byte & 0b11111;
      if (value < ALPHABET.length && letters.length < 8) letters += ALPHABET[value];
    }
  }
  return `${letters.slice(0, 4)}-${letters.slice(4)}`;
}

/** Accept codes typed with spaces, lower case or no dash. */
export function normalizeUserCode(input: string): string | null {
  const letters = input.toUpperCase().replace(/[^A-Z]/g, "");
  if (letters.length !== 8 || [...letters].some((letter) => !ALPHABET.includes(letter))) return null;
  return `${letters.slice(0, 4)}-${letters.slice(4)}`;
}

function oauthError(error: string, status = 400, description?: string): Response {
  return json({ error, ...(description ? { error_description: description } : {}) }, status);
}

/** POST /device/code */
export async function deviceCode(request: Request, env: Env): Promise<Response> {
  const input = await fields(request);
  const clientId = input.client_id ?? "";
  if (!CLIENTS.has(clientId)) return oauthError("invalid_client", 401, "Unknown client.");
  const deviceCode = `dc_${base64url(randomBytes(32))}`;
  const code = userCode();
  await createDeviceCode(env.DB, {
    deviceCodeHash: await sha256Hex(deviceCode),
    userCode: code,
    clientId,
    machineName: clean(input.name, 64) || "Trading Max",
    app: clean(input.app, 64) || clientId,
    expiresAt: Date.now() + EXPIRES_IN * 1000,
  });
  const verification = `${env.PUBLIC_ORIGIN}/device`;
  return json({
    device_code: deviceCode,
    user_code: code,
    verification_uri: verification,
    verification_uri_complete: `${verification}?code=${code}`,
    expires_in: EXPIRES_IN,
    interval: INTERVAL,
  });
}

/** POST /device/token */
export async function deviceToken(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const input = await fields(request);
  if (input.grant_type !== DEVICE_GRANT) return oauthError("unsupported_grant_type");
  if (!CLIENTS.has(input.client_id ?? "")) return oauthError("invalid_client", 401);
  const hash = await sha256Hex(input.device_code ?? "");
  const row = await deviceCodeByHash(env.DB, hash);
  if (row === null || row.client_id !== input.client_id) return oauthError("invalid_grant");
  const now = Date.now();
  if (row.expires_at <= now) return oauthError("expired_token");
  if (row.status === "pending" && row.polled_at !== null && now - row.polled_at < (INTERVAL - 1) * 1000) {
    await markPolled(env.DB, hash, now);
    return oauthError("slow_down");
  }
  await markPolled(env.DB, hash, now);
  switch (row.status) {
    case "pending":
      return oauthError("authorization_pending");
    case "denied":
      return oauthError("access_denied");
    case "used":
      return oauthError("invalid_grant");
  }
  if (row.account_id === null) return oauthError("invalid_grant");
  const credential = `mc_${base64url(randomBytes(32))}`;
  const machine = await linkMachine(env.DB, row, await sha256Hex(credential));
  if (!machine) return oauthError("invalid_grant");
  const hub = env.HUBS.get(env.HUBS.idFromName(row.account_id));
  await hub.linked();
  if (row.replaces_machine_id) ctx.waitUntil(hub.disconnect(row.replaces_machine_id));
  return json({
    access_token: credential,
    token_type: "Bearer",
    machine_id: machine,
    link_uri: `${env.PUBLIC_ORIGIN.replace(/^http/, "ws")}/link`,
  });
}

/** POST /device/approve, from the device page after sign-in. */
export async function approveDevice(request: Request, env: Env): Promise<Response> {
  if (!sameOrigin(request, env.PUBLIC_ORIGIN)) return json({ error: "forbidden" }, 403);
  const account = await sessionAccount(request, env);
  if (account === null) return json({ error: "expired" }, 401);
  const input = await fields(request);
  const code = normalizeUserCode(input.code ?? "");
  if (code === null) return json({ error: "expired" }, 400);
  if (input.decision !== "approve" && input.decision !== "deny") return json({ error: "invalid_request" }, 400);
  const replace = input.replace ?? null;
  if (input.decision === "approve") {
    const current = await linkedMachine(env.DB, account);
    if ((current?.id ?? null) !== replace) return json({ error: "confirm_replacement" }, 409);
  }
  const decided = await decideDeviceCode(
    env.DB,
    code,
    input.decision === "approve" ? { status: "approved", account, replace } : { status: "denied" },
  );
  return decided ? json({ ok: true }) : json({ error: "expired" }, 409);
}

/** POST /machine/unlink, from Trading Max: revoke its own credential and close the link. */
export async function unlinkMachine(request: Request, env: Env): Promise<Response> {
  const token = bearer(request);
  if (token === null || !token.startsWith("mc_")) return new Response(null, { status: 401 });
  const machine = await machineByCredential(env.DB, await sha256Hex(token));
  if (!machine || !(await revokeMachine(env.DB, machine.account_id, machine.id))) return new Response(null, { status: 401 });
  await env.HUBS.get(env.HUBS.idFromName(machine.account_id)).unlinked(machine.id);
  return new Response(null, { status: 204 });
}

/** GET /device: confirm a code, signing in or creating an account on the way. */
export async function devicePage(request: Request, env: Env, lang: Lang): Promise<Response> {
  const title = t(lang, "linkTitle");
  const raw = new URL(request.url).searchParams.get("code");
  if (raw === null) return codeEntry(lang, false);
  const code = normalizeUserCode(raw);
  const row = code === null ? null : await deviceCodeByUserCode(env.DB, code);
  if (code === null || row === null) return codeEntry(lang, true);
  const account = await sessionAccount(request, env);
  const done = (message: string) => page(lang, title, `<h1>${escape(title)}</h1><p>${escape(message)}</p>`);
  if ((row.status === "approved" || row.status === "used") && row.account_id === account) return done(t(lang, "linked"));
  if (row.status === "denied") return done(t(lang, "linkCancelled"));
  if (row.status !== "pending" || row.expires_at <= Date.now()) return done(t(lang, "codeExpired"));

  const machine = `<p class="meta">${escape(row.machine_name)} · ${escape(row.app)}</p>`;
  const parts = [`<h1>${escape(title)}</h1>`, `<p>${h(lang, "linkLead")}</p>`, `<p class="code">${escape(code)}</p>`, machine];
  if (account !== null) {
    const current = await linkedMachine(env.DB, account);
    if (current !== null) {
      parts.push(
        `<p class="warn">${h(lang, "linkReplaces", { name: current.name, date: formatDate(current.created_at) })}</p>`,
      );
    }
    const data: Record<string, string> = current ? { code, replace: current.id } : { code };
    const confirm = stepButton(t(lang, current ? "replace" : "link"), "approve", { primary: true, data });
    parts.push(`<div class="actions">${confirm}${stepButton(t(lang, "cancel"), "deny", { data: { code } })}</div>`);
  } else {
    parts.push(
      `<div class="actions">${stepButton(t(lang, "signInAndLink"), "signin approve", { primary: true, data: { code } })}</div>`,
      `<p class="note">${h(lang, "newHere")} ${stepButton(t(lang, "createAndLink"), "register approve", { className: "quiet", data: { code } })}</p>`,
    );
  }
  parts.push(status(lang));
  return page(lang, title, parts.join("\n"));
}

function codeEntry(lang: Lang, invalid: boolean): Response {
  const title = t(lang, "linkTitle");
  return page(
    lang,
    title,
    `<h1>${escape(title)}</h1>
<p>${h(lang, invalid ? "codeExpired" : "enterCode")}</p>
<form method="get" action="/device" class="actions">
<input type="text" name="code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" maxlength="9" required aria-label="${h(lang, "enterCode")}">
<button type="submit" class="primary">${h(lang, "continue")}</button>
</form>`,
    { status: invalid ? 404 : 200 },
  );
}

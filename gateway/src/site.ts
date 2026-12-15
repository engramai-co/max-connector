/** Everything that is not the OAuth-protected MCP endpoint: pages, linking and the demo. */
import { limitToRatios, machineAgents, revokeAgent, revokeMachine } from "./accounts";
import { bearer, machineIdentity } from "./auth";
import { authorize } from "./authorize";
import { CLIENT_SCRIPT } from "./client";
import type { Grant } from "./contract";
import { approveDevice, deviceCode, devicePage, deviceToken, unlinkMachine } from "./device";
import type { Env } from "./env";
import { ACCOUNT_HEADER, MACHINE_HEADER } from "./hub";
import { allowed, clientAddress } from "./limits";
import { DEMO_INSTRUCTIONS, handleMcp, type McpContext } from "./mcp";
import { evidencePage } from "./pages";
import { passkeyRoute } from "./passkeys";
import { clearSession, sessionAccount } from "./session";
import { accountPage, homePage, signInPage, type LanguageQuery } from "./site-pages";
import { errorPage, language, t, type Lang } from "./ui";
import { fields, json, sameOrigin, sha256Hex } from "./util";

/** What anyone may read from the public demo: synthetic facts at ratio precision. */
const DEMO_GRANT: Grant = {
  agent: "demo",
  agent_name: "Public demo",
  scopes: ["portfolio.read", "memory.read", "memory.draft"],
  disclosure: "ratios",
};

const EVIDENCE = /^\/demo\/e\/(ev_[0-9a-z]{4,40})$/;
const OWN_EVIDENCE = /^\/e\/(ev_[0-9a-z]{4,40})$/;

const OWNER_GRANT: Grant = {
  agent: "owner",
  agent_name: "Account owner",
  scopes: ["portfolio.read"],
  disclosure: "ratios",
};

export const site = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const lang = language(request);
    switch (url.pathname) {
      case "/":
        return home(request, env, url, lang);
      case "/healthz":
        return new Response("ok\n");
      case "/static/connect.js":
        return script();
      case "/link":
        return link(request, env);
      case "/demo/mcp":
        return handleMcp(request, {
          ...demo(env),
          limit: () => allowed(env.DEMO_LIMIT, `demo:${clientAddress(request)}`),
        });
      case "/authorize":
        return authorize(request, env, lang);
      case "/device":
        if (request.method !== "GET") return methodNotAllowed();
        if (!(await allowed(env.DEMO_LIMIT, `device:${clientAddress(request)}`))) {
          return errorPage(lang, t(lang, "failed"), 429);
        }
        return devicePage(request, env, lang);
      case "/device/code":
        return post(request, () => deviceCode(request, env));
      case "/device/token":
        return post(request, () => deviceToken(request, env, ctx));
      case "/device/approve":
        return post(request, async () =>
          (await allowed(env.DEMO_LIMIT, `approve:${clientAddress(request)}`))
            ? approveDevice(request, env)
            : Response.json({ error: "rate_limited" }, { status: 429 }),
        );
      case "/machine/agents": {
        if (request.method !== "GET") return methodNotAllowed();
        const token = bearer(request);
        const agents = token?.startsWith("mc_") ? await machineAgents(env.DB, await sha256Hex(token)) : null;
        return agents === null ? json({ error: "unauthorized" }, 401) : json({ agents });
      }
      case "/machine/unlink":
        return post(request, () => unlinkMachine(request, env));
      case "/account/signout":
      case "/account/disconnect":
      case "/account/precision":
      case "/account/unlink":
        return post(request, () => accountAction(request, env, ctx, url, lang));
    }
    const passkey = await passkeyRoute(request, env, url.pathname);
    if (passkey !== null) return passkey;
    const own = OWN_EVIDENCE.exec(url.pathname);
    if (own?.[1] && request.method === "GET") return ownEvidence(request, env, lang, own[1]);
    const evidence = EVIDENCE.exec(url.pathname);
    if (evidence?.[1] && request.method === "GET") {
      return evidencePage(evidence[1], demo(env), lang === "zh" ? "合成数据演示" : "Synthetic demo", lang);
    }
    return new Response("Not found.\n", { status: 404 });
  },
};

function demo(env: Env): McpContext {
  return {
    hub: env.HUBS.get(env.HUBS.idFromName(env.DEMO_ACCOUNT)),
    grant: DEMO_GRANT,
    deadlineMs: Number(env.CALL_DEADLINE_MS) || 15_000,
    instructions: DEMO_INSTRUCTIONS,
  };
}

function accountLanguage(url: URL, fallback: Lang): { lang: Lang; query: LanguageQuery } {
  const choices = url.searchParams.getAll("lang");
  const lang = choices.length === 1 ? choices[0] : undefined;
  return lang === "en" || lang === "zh" ? { lang, query: `?lang=${lang}` } : { lang: fallback, query: "" };
}

async function home(request: Request, env: Env, url: URL, fallback: Lang): Promise<Response> {
  if (request.method !== "GET") return methodNotAllowed();
  const { lang, query } = accountLanguage(url, fallback);
  const account = await sessionAccount(request, env);
  return account === null ? homePage(lang) : accountPage(env, lang, account, query);
}

/** The fact behind a link in an agent's answer, for the signed-in owner only. */
async function ownEvidence(request: Request, env: Env, lang: Lang, id: string): Promise<Response> {
  const account = await sessionAccount(request, env);
  if (account === null) return signInPage(lang);
  return evidencePage(
    id,
    {
      hub: env.HUBS.get(env.HUBS.idFromName(account)),
      grant: OWNER_GRANT,
      deadlineMs: Number(env.CALL_DEADLINE_MS) || 15_000,
    },
    t(lang, "yourEvidence"),
    lang,
  );
}

function script(): Response {
  return new Response(CLIENT_SCRIPT, {
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function methodNotAllowed(): Response {
  return new Response("Method not allowed.\n", { status: 405 });
}

function post(request: Request, handler: () => Promise<Response>): Promise<Response> | Response {
  return request.method === "POST" ? handler() : methodNotAllowed();
}

/** Trading Max opens the link; nothing on the machine listens. */
async function link(request: Request, env: Env): Promise<Response> {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return new Response("Expected a WebSocket upgrade.\n", { status: 426 });
  }
  const identity = await machineIdentity(request, env);
  if (identity === null) return new Response("Unknown or revoked machine credential.\n", { status: 401 });
  const forwarded = new Request(request);
  forwarded.headers.set(ACCOUNT_HEADER, identity.account);
  if (identity.machine) forwarded.headers.set(MACHINE_HEADER, identity.machine);
  else forwarded.headers.delete(MACHINE_HEADER);
  forwarded.headers.delete("Authorization");
  return env.HUBS.get(env.HUBS.idFromName(identity.account)).fetch(forwarded);
}

async function accountAction(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
  fallback: Lang,
): Promise<Response> {
  const action = url.pathname;
  const { lang, query } = accountLanguage(url, fallback);
  if (!sameOrigin(request, env.PUBLIC_ORIGIN)) return errorPage(lang, t(lang, "expired"), 403);
  if (action === "/account/signout") return home303(query, clearSession());
  const account = await sessionAccount(request, env);
  if (account === null) return home303(query);
  const input = await fields(request);
  const id = input.id ?? "";
  if (action === "/account/disconnect" && (await revokeAgent(env.DB, account, id))) {
    ctx.waitUntil(revokeGrants(env, account, id));
  }
  if (action === "/account/precision") {
    if (input.precision !== "ratios") return errorPage(lang, t(lang, "reconnectAmounts"), 400);
    await limitToRatios(env.DB, account, id);
  }
  if (action === "/account/unlink" && (await revokeMachine(env.DB, account, id))) {
    await env.HUBS.get(env.HUBS.idFromName(account)).unlinked(id);
  }
  return home303(query);
}

function home303(query: LanguageQuery, cookie?: string): Response {
  const headers = new Headers({ Location: `/${query}` });
  if (cookie) headers.set("Set-Cookie", cookie);
  return new Response(null, { status: 303, headers });
}

/** The agent row already blocks the next call; this removes its tokens as well. */
async function revokeGrants(env: Env, account: string, agent: string): Promise<void> {
  let cursor: string | undefined;
  do {
    const grants = await env.OAUTH_PROVIDER.listUserGrants(account, cursor ? { cursor } : {});
    for (const grant of grants.items) {
      if ((grant.metadata as { agent?: string } | null)?.agent === agent) {
        await env.OAUTH_PROVIDER.revokeGrant(grant.id, account);
      }
    }
    cursor = grants.cursor;
  } while (cursor);
}

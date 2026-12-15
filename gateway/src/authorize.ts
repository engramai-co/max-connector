/** The OAuth authorization endpoint: sign in, then choose what the agent may read. */
import {
  AuthorizationError,
  authorizationErrorRedirect,
  CimdFetchError,
  type ConsentDescription,
} from "@cloudflare/workers-oauth-provider";

import { connectAgent, linkedMachine } from "./accounts";
import { validScopes, type Disclosure, type Scope } from "./contract";
import type { Env } from "./env";
import { sessionAccount } from "./session";
import { signInPage } from "./site-pages";
import { errorPage, escape, h, page, t, type Lang } from "./ui";
import { clean, sameOrigin, signValue, verifyValue } from "./util";

interface Consent {
  handle: string;
  machine: string | null;
}

function consentKey(env: Env, account: string): string {
  return `${env.SESSION_SECRET}:consent:${account}`;
}

export async function authorize(request: Request, env: Env, lang: Lang): Promise<Response> {
  try {
    if (request.method === "GET") return await consent(request, env, lang);
    if (request.method === "POST") return await decide(request, env, lang);
    return new Response("Method not allowed.\n", { status: 405 });
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
    if (error instanceof AuthorizationError) return errorPage(lang, `${error.description} ${t(lang, "startAgain")}`, 400);
    if (error instanceof CimdFetchError) return errorPage(lang, `This agent could not be verified. ${t(lang, "startAgain")}`, 400);
    throw error;
  }
}

async function consent(request: Request, env: Env, lang: Lang): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const params = new URL(request.url).searchParams;
  if (new Set(params.keys()).size !== [...params].length) return errorPage(lang, t(lang, "startAgain"), 400);
  const authRequest = await oauth.parseAuthRequest(request);
  if (authRequest.codeChallengeMethod !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(authRequest.codeChallenge ?? "")) {
    return Response.redirect(authorizationErrorRedirect(authRequest, "invalid_request", "S256 PKCE is required."), 302);
  }
  const { scope } = authRequest;
  if (
    !validScopes(scope) || new Set(scope).size !== scope.length ||
    (scope.length > 0 && !scope.includes("portfolio.read") && !scope.includes("memory.read")) ||
    (scope.includes("amounts.read") && !scope.includes("portfolio.read"))
  ) {
    return Response.redirect(authorizationErrorRedirect(authRequest, "invalid_scope"), 302);
  }
  const account = await sessionAccount(request, env);
  const details = await oauth.describeConsent(authRequest);
  if (account === null) return signInPage(lang, t(lang, "allowTitle", { agent: details.clientName }));
  const machine = await linkedMachine(env.DB, account);
  let machineLine = t(lang, "machineNone");
  if (machine !== null) {
    const status = await env.HUBS.get(env.HUBS.idFromName(account)).status();
    machineLine = t(lang, status.online ? "machineOnline" : "machineOffline", { name: machine.name });
  }
  const transaction = await oauth.beginConsent(authRequest);
  const handle = await signValue(consentKey(env, account), { handle: transaction.handle, machine: machine?.id ?? null });
  return page(lang, t(lang, "allowTitle", { agent: details.clientName }), consentBody(lang, details, handle, machineLine), {
    headers: transaction.headers,
    formAction: false,
  });
}

function consentBody(lang: Lang, details: ConsentDescription, handle: string, machineLine: string): string {
  const agent = details.clientName;
  const requested = new Set(details.scope);
  const offered = (scope: Scope) => requested.size === 0 || requested.has(scope);
  const portfolio = offered("portfolio.read");
  const memory = offered("memory.read");
  const choice = (name: string, value: string, label: string, hint: string, checked: boolean, type = "radio") =>
    `<label class="choice"><input type="${type}" name="${name}" value="${value}"${checked ? " checked" : ""}><span>${escape(label)}${hint ? `<small>${escape(hint)}</small>` : ""}</span></label>`;
  return `<h1>${h(lang, "allowTitle", { agent })}</h1>
<p class="meta">${details.clientDomain ? h(lang, "publishedBy", { domain: details.clientDomain }) : h(lang, "unverified")} ${h(lang, "sendsTo", { host: details.redirectHost })}</p>
${details.redirectIsLoopback ? `<p class="warn">${h(lang, "loopback")}</p>` : ""}
<form method="post" action="/authorize" autocomplete="off">
<input type="hidden" name="handle" value="${escape(handle)}">
<fieldset>
<legend>${h(lang, "mayRead")}</legend>
${portfolio ? choice("read", "portfolio", t(lang, "readPortfolio"), "", true) : ""}
${memory ? choice("read", "memory", t(lang, "readMemory"), "", !portfolio) : ""}
${portfolio && memory ? choice("read", "both", t(lang, "readBoth"), t(lang, "readHint"), false) : ""}
${offered("memory.draft") ? choice("draft", "yes", t(lang, "drafting"), "", false, "checkbox") : ""}
</fieldset>
${portfolio ? `<fieldset data-precision>
<legend>${h(lang, "precision")}</legend>
${choice("precision", "ratios", t(lang, "ratios"), t(lang, "ratiosHint"), true)}
${offered("amounts.read") ? choice("precision", "amounts", t(lang, "amounts"), t(lang, "amountsHint"), false) : ""}
${requested.has("amounts.read") ? `<p class="meta">${h(lang, "askedAmounts", { agent })}</p>` : ""}
</fieldset>` : ""}
<p class="note">${escape(machineLine)}</p>
<p class="note">${h(lang, "recipient", { agent })} ${h(lang, "noOrders")}</p>
<div class="actions">
<button type="submit" name="decision" value="approve" class="primary">${h(lang, "allow")}</button>
<button type="submit" name="decision" value="deny">${h(lang, "deny")}</button>
</div>
</form>`;
}

/** The scopes and precision chosen on the consent page. */
export function chosen(form: FormData): { scopes: Scope[]; disclosure: Disclosure } | null {
  const read = form.get("read") ?? "portfolio";
  const draft = form.get("draft");
  const disclosure = form.get("precision") ?? "ratios";
  if (draft !== null && draft !== "yes" && draft !== "") return null;
  if (disclosure !== "ratios" && disclosure !== "amounts") return null;
  const scopes: Scope[] = [];
  if (read === "both" || read === "portfolio") scopes.push("portfolio.read");
  if (read === "both" || read === "memory") scopes.push("memory.read");
  if (scopes.length === 0 || (read === "memory" && disclosure === "amounts")) return null;
  if (draft === "yes") scopes.push("memory.draft");
  if (disclosure === "amounts") scopes.push("amounts.read");
  return { scopes, disclosure };
}

async function decide(request: Request, env: Env, lang: Lang): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  if (!sameOrigin(request, env.PUBLIC_ORIGIN)) return errorPage(lang, t(lang, "startAgain"), 403);
  const account = await sessionAccount(request, env);
  if (account === null) return errorPage(lang, `${t(lang, "expired")} ${t(lang, "startAgain")}`, 401);
  const form = await request.formData().catch(() => null);
  if (!form || new Set(form.keys()).size !== [...form].length) return errorPage(lang, t(lang, "startAgain"), 400);
  const transaction = await verifyValue<Consent>(consentKey(env, account), String(form.get("handle") ?? ""));
  if (!transaction) return errorPage(lang, t(lang, "startAgain"), 400);
  const { handle, machine } = transaction;
  if (form.get("decision") === "deny") {
    const denied = await oauth.denyConsent(request, handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }
  const choice = chosen(form);
  if (!choice || form.get("decision") !== "approve") return errorPage(lang, t(lang, "startAgain"), 400);
  const { scopes, disclosure } = choice;
  const approved = await oauth.approveConsent(request, handle);
  const requested = approved.request.scope;
  if (requested.length && scopes.some((scope) => !requested.includes(scope))) {
    return errorPage(lang, t(lang, "startAgain"), 400);
  }
  const details = await oauth.describeConsent(approved.request);
  const agent = await connectAgent(
    env.DB,
    {
      account_id: account,
      client_id: approved.request.clientId,
      name: details.clientName === details.clientId ? "Agent" : clean(details.clientName, 128) || "Agent",
      domain: details.clientDomain ?? null,
      redirect_host: details.redirectHost.slice(0, 255),
      scopes,
      disclosure,
    },
    machine,
    details.clientDomain === undefined,
  );
  if (!agent) return errorPage(lang, t(lang, "startAgain"), 409);
  const { redirectTo } = await oauth.completeAuthorization({
    request: approved.request,
    userId: account,
    metadata: { agent },
    scope: scopes,
    props: { account, agent },
  });
  approved.headers.set("Location", redirectTo);
  return new Response(null, { status: 302, headers: approved.headers });
}

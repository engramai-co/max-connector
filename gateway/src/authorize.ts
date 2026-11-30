/** The OAuth authorization endpoint: sign in, then choose what the agent may read. */
import { AuthorizationError, CimdFetchError, type ConsentDescription } from "@cloudflare/workers-oauth-provider";

import { connectAgent, linkedMachine } from "./accounts";
import type { Disclosure, Scope } from "./contract";
import type { Env } from "./env";
import { sessionAccount } from "./session";
import { signInPage } from "./site-pages";
import { errorPage, escape, h, page, t, type Lang } from "./ui";
import { sameOrigin } from "./util";

export const SCOPES: Scope[] = ["portfolio.read", "memory.read", "memory.draft", "amounts.read"];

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
  const authRequest = await oauth.parseAuthRequest(request);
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
  return page(lang, t(lang, "allowTitle", { agent: details.clientName }), consentBody(lang, details, transaction.handle, machineLine), {
    headers: transaction.headers,
    formAction: false,
  });
}

function consentBody(lang: Lang, details: ConsentDescription, handle: string, machineLine: string): string {
  const agent = details.clientName;
  const requested = new Set(details.scope);
  const memoryOnly = requested.has("memory.read") && !requested.has("portfolio.read");
  const portfolioOnly = requested.has("portfolio.read") && !requested.has("memory.read");
  const read = memoryOnly ? "memory" : portfolioOnly ? "portfolio" : "both";
  const choice = (name: string, value: string, label: string, hint: string, checked: boolean, type = "radio") =>
    `<label class="choice"><input type="${type}" name="${name}" value="${value}"${checked ? " checked" : ""}><span>${escape(label)}${hint ? `<small>${escape(hint)}</small>` : ""}</span></label>`;
  return `<h1>${h(lang, "allowTitle", { agent })}</h1>
<p class="meta">${details.clientDomain ? h(lang, "publishedBy", { domain: details.clientDomain }) : h(lang, "unverified")} ${h(lang, "sendsTo", { host: details.redirectHost })}</p>
${details.redirectIsLoopback ? `<p class="warn">${h(lang, "loopback")}</p>` : ""}
<form method="post" action="/authorize">
<input type="hidden" name="handle" value="${escape(handle)}">
<fieldset>
<legend>${h(lang, "mayRead")}</legend>
${choice("read", "both", t(lang, "readBoth"), t(lang, "readHint"), read === "both")}
${choice("read", "portfolio", t(lang, "readPortfolio"), "", read === "portfolio")}
${choice("read", "memory", t(lang, "readMemory"), "", read === "memory")}
${choice("draft", "yes", t(lang, "drafting"), "", true, "checkbox")}
</fieldset>
<fieldset>
<legend>${h(lang, "precision")}</legend>
${choice("precision", "ratios", t(lang, "ratios"), t(lang, "ratiosHint"), true)}
${choice("precision", "amounts", t(lang, "amounts"), t(lang, "amountsHint"), false)}
${requested.has("amounts.read") ? `<p class="meta">${h(lang, "askedAmounts", { agent })}</p>` : ""}
</fieldset>
<p class="note">${escape(machineLine)}</p>
<p class="note">${h(lang, "recipient", { agent })} ${h(lang, "noOrders")}</p>
<div class="actions">
<button type="submit" name="decision" value="approve" class="primary">${h(lang, "allow")}</button>
<button type="submit" name="decision" value="deny">${h(lang, "deny")}</button>
</div>
</form>`;
}

/** The scopes and precision chosen on the consent page. */
export function chosen(form: FormData): { scopes: Scope[]; disclosure: Disclosure } {
  const read = String(form.get("read") ?? "both");
  const scopes: Scope[] = [];
  if (read === "both" || read === "portfolio") scopes.push("portfolio.read");
  if (read === "both" || read === "memory") scopes.push("memory.read");
  if (scopes.length === 0) scopes.push("portfolio.read");
  if (form.get("draft") === "yes") scopes.push("memory.draft");
  const disclosure: Disclosure = form.get("precision") === "amounts" ? "amounts" : "ratios";
  if (disclosure === "amounts") scopes.push("amounts.read");
  return { scopes, disclosure };
}

async function decide(request: Request, env: Env, lang: Lang): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  if (!sameOrigin(request, env.PUBLIC_ORIGIN)) return errorPage(lang, t(lang, "startAgain"), 403);
  const account = await sessionAccount(request, env);
  if (account === null) return errorPage(lang, `${t(lang, "expired")} ${t(lang, "startAgain")}`, 401);
  const form = await request.formData();
  const handle = String(form.get("handle") ?? "");
  if (form.get("decision") !== "approve") {
    const denied = await oauth.denyConsent(request, handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }
  const { scopes, disclosure } = chosen(form);
  const approved = await oauth.approveConsent(request, handle, { scope: scopes });
  const details = await oauth.describeConsent(approved.request);
  const agent = await connectAgent(
    env.DB,
    {
      account_id: account,
      client_id: approved.request.clientId,
      name: details.clientName.slice(0, 128),
      domain: details.clientDomain ?? null,
      redirect_host: details.redirectHost.slice(0, 255),
      scopes,
      disclosure,
    },
    // A client that registered itself has one connection per account. A client
    // identified by its metadata document may be connected from several places.
    details.clientDomain === undefined,
  );
  const { redirectTo } = await oauth.completeAuthorization({
    request: approved.request,
    userId: account,
    metadata: { agent },
    scope: scopes,
    props: { account, agent },
  });
  console.log(JSON.stringify({ event: "agent_connected", disclosure, scopes: scopes.length }));
  approved.headers.set("Location", redirectTo);
  return new Response(null, { status: 302, headers: approved.headers });
}

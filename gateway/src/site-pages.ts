/** The sign-in page and the account page. */
import { activeAgents, linkedMachine, recentCalls, type AgentRow } from "./accounts";
import type { Env } from "./env";
import { escape, formatDate, formatTime, h, page, status, stepButton, t, type Lang } from "./ui";

const SOURCE = "https://github.com/engramai-co/max-connector";

export type LanguageQuery = "" | `?lang=${Lang}`;

/** Sign in or create an account, then reload the page that asked for it. */
export function signInPage(lang: Lang, heading?: string): Response {
  const title = heading ?? t(lang, "signInTitle");
  return page(
    lang,
    title,
    `<h1>${escape(title)}</h1>
<p>${h(lang, "signInLead")}</p>
<div class="actions">${stepButton(t(lang, "signIn"), "signin", { primary: true })}</div>
<p class="note">${h(lang, "newHere")} ${stepButton(t(lang, "createAccount"), "register", { className: "quiet" })}</p>
${status(lang)}`,
  );
}

export function homePage(lang: Lang): Response {
  return page(
    lang,
    "Max Connect",
    `<h1>Max Connect</h1>
<p>${h(lang, "tagline")}</p>
<p>${h(lang, "signInLead")}</p>
<div class="actions">${stepButton(t(lang, "signIn"), "signin", { primary: true })}</div>
<p class="note">${h(lang, "newHere")} ${stepButton(t(lang, "createAccount"), "register", { className: "quiet" })}</p>
${status(lang)}
<p class="note"><a href="${SOURCE}">${h(lang, "source")}</a></p>`,
    { brand: false },
  );
}

function scopes(lang: Lang, agent: AgentRow): string {
  const parts: string[] = [];
  if (agent.scopes.includes("portfolio.read")) parts.push(t(lang, "scopePortfolio"));
  if (agent.scopes.includes("memory.read")) parts.push(t(lang, "scopeMemory"));
  if (agent.scopes.includes("memory.draft")) parts.push(t(lang, "scopeDraft"));
  parts.push(t(lang, agent.disclosure === "amounts" ? "precisionAmounts" : "precisionRatios"));
  return parts.join(" · ");
}

export async function accountPage(env: Env, lang: Lang, account: string, query: LanguageQuery): Promise<Response> {
  const [machine, agents, calls] = await Promise.all([
    linkedMachine(env.DB, account),
    activeAgents(env.DB, account),
    recentCalls(env.DB, account),
  ]);
  const sections: string[] = [`<h1>Max Connect</h1>`];

  sections.push(`<h2>${h(lang, "tradingMax")}</h2>`);
  if (machine === null) {
    sections.push(`<p class="muted">${h(lang, "notLinked")}</p>`);
  } else {
    const live = await env.HUBS.get(env.HUBS.idFromName(account)).status();
    const state = live.online
      ? t(lang, "online")
      : live.lastSeen
        ? t(lang, "offlineSince", { time: formatTime(Date.parse(live.lastSeen)) })
        : t(lang, "offline");
    sections.push(`<div class="list"><div class="row"><div>${escape(machine.name)}<div class="meta">${escape(state)} · ${escape(machine.app)} · ${h(lang, "linkedOn", { date: formatDate(machine.created_at) })}</div></div>
<form method="post" action="/account/unlink${query}"><input type="hidden" name="id" value="${escape(machine.id)}"><button type="submit" class="danger">${h(lang, "unlink")}</button></form></div></div>`);
  }

  sections.push(`<h2>${h(lang, "agents")}</h2>`);
  if (agents.length === 0) {
    sections.push(`<p class="muted">${h(lang, "noAgents", { url: `${env.PUBLIC_ORIGIN}/mcp` })}</p>`);
  } else {
    const rows = agents.map((agent) => {
      const used = agent.last_used_at ? t(lang, "lastUsed", { time: formatTime(agent.last_used_at) }) : t(lang, "neverUsed");
      const name = agent.domain ? `${escape(agent.name)} <span class="meta">${escape(agent.domain)}</span>` : escape(agent.name);
      const precision = agent.disclosure === "amounts"
        ? `<form method="post" action="/account/precision${query}"><input type="hidden" name="id" value="${escape(agent.id)}"><input type="hidden" name="precision" value="ratios"><button type="submit">${h(lang, "useRatios")}</button></form>`
        : "";
      return `<div class="row"><div>${name}<div class="meta">${escape(scopes(lang, agent))} · ${escape(used)}</div></div>
<div class="actions tight">${precision}
<form method="post" action="/account/disconnect${query}"><input type="hidden" name="id" value="${escape(agent.id)}"><button type="submit" class="danger">${h(lang, "disconnect")}</button></form></div></div>`;
    });
    sections.push(`<div class="list">${rows.join("")}</div>`);
    if (agents.some((agent) => agent.disclosure === "ratios" && agent.scopes.includes("portfolio.read"))) {
      sections.push(`<p class="meta">${h(lang, "reconnectAmounts")}</p>`);
    }
  }

  sections.push(`<h2>${h(lang, "calls")}</h2>`);
  if (calls.length === 0) {
    sections.push(`<p class="muted">${h(lang, "noCalls")}</p>`);
  } else {
    const names = new Map(agents.map((agent) => [agent.id, agent.name]));
    const rows = calls
      .map(
        (call) =>
          `<tr><td>${escape(formatTime(call.at))}</td><td>${escape(names.get(call.agent_id) ?? "—")}</td><td>${escape(call.tool)}</td><td>${escape(call.outcome)} · ${call.ms} ms</td></tr>`,
      )
      .join("");
    sections.push(
      `<table><thead><tr><th>${h(lang, "callTime")}</th><th>${h(lang, "callAgent")}</th><th>${h(lang, "callTool")}</th><th>${h(lang, "callOutcome")}</th></tr></thead><tbody>${rows}</tbody></table>`,
    );
  }

  sections.push(
    `<form method="post" action="/account/signout${query}" class="actions"><button type="submit">${h(lang, "signOut")}</button></form>`,
    `<p class="note"><a href="${SOURCE}">${h(lang, "source")}</a></p>`,
  );
  return page(lang, "Max Connect", sections.join("\n"), { brand: false });
}

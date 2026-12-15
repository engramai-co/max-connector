import { acceptablePack, describe, type Localized } from "./contract";
import { ask } from "./hub";
import type { McpContext } from "./mcp";

interface Value {
  name: string;
  unit: string;
  value: number | string;
  currency?: string | null;
}

interface Fact {
  id: string;
  text: { en?: string | null; zh?: string | null };
  values?: Value[];
  as_of: string;
  source: string;
}

interface Lead {
  id: string;
  headline: string;
  publisher: string;
  published_at: string;
}

interface Pack {
  snapshot?: string | null;
  facts?: Fact[];
  leads?: Lead[];
}

const STATUS: Record<string, number> = {
  evidence_not_found: 404,
  evidence_expired: 410,
  scope_denied: 403,
  machine_offline: 503,
  machine_not_linked: 503,
  machine_outdated: 503,
  deadline_exceeded: 504,
};

const MINUS = "\u2212";

/** The public demo's evidence page: the fact behind a link, read through `verify`. */
export async function evidencePage(id: string, context: McpContext, label: string): Promise<Response> {
  const reply = await ask(context.hub, {
    tool: "verify",
    arguments: { id },
    grant: context.grant,
    deadlineMs: context.deadlineMs,
  });
  if (reply.type === "error") {
    const message = describe(reply.code, {
      last_seen: reply.lastSeen ?? "an unknown time",
      detail: "no detail",
      required: "the latest version",
    });
    return page(label, message, "", STATUS[reply.code] ?? 502);
  }
  if (!acceptablePack(reply.pack, "verify", context.grant)) {
    return page(label, describe("pack_rejected"), "", 502);
  }
  const pack = reply.pack as Pack;
  const fact = pack.facts?.find((item) => item.id === id);
  if (fact !== undefined) {
    const rows = [
      ...(fact.values ?? []).map((value) => row(value.name.replaceAll("_", " "), formatValue(value))),
      row("As of", fact.as_of),
      row("Source", fact.source),
      ...(pack.snapshot ? [row("Snapshot", pack.snapshot)] : []),
      row("Fact", `<code>${escape(fact.id)}</code>`, true),
    ];
    return page(label, { en: fact.text.en ?? "", zh: fact.text.zh ?? "" }, rows.join(""), 200);
  }
  const lead = pack.leads?.find((item) => item.id === id);
  if (lead !== undefined) {
    const rows = [
      row("Publisher", lead.publisher),
      row("Published", lead.published_at),
      row("Fact", `<code>${escape(lead.id)}</code>`, true),
    ];
    const note = { en: lead.headline, zh: "新闻标题只是线索，不代表价格变动的原因。" };
    return page(label, note, rows.join(""), 200);
  }
  return page(label, describe("evidence_not_found"), "", 404);
}

function formatValue(value: Value): string {
  const number = typeof value.value === "number" ? value.value : Number.NaN;
  const signed = (text: string, negative: boolean) => (negative ? `${MINUS}${text}` : text);
  switch (value.unit) {
    case "ratio":
      return signed(`${Math.abs(number * 100).toFixed(2)}%`, number < 0);
    case "percentage_points":
      return signed(`${Math.abs(number).toFixed(2)} pp`, number < 0);
    case "money":
    case "price":
      return `${number.toLocaleString("en-GB", { maximumFractionDigits: 2 })}${value.currency ? ` ${value.currency}` : ""}`;
    default:
      return String(value.value);
  }
}

function row(term: string, detail: string, trusted = false): string {
  return `<dt>${escape(term)}</dt><dd>${trusted ? detail : escape(detail)}</dd>`;
}

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

function page(label: string, statement: Localized, rows: string, status: number): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Max Connect</title>
<style>
:root { color-scheme: light dark; font: 16px/1.5 -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif; }
body { margin: 0; padding: 48px 24px; }
main { max-width: 640px; margin: 0 auto; }
.label { font-size: 13px; opacity: 0.6; margin: 0 0 24px; }
h1 { font-size: 22px; font-weight: 600; margin: 0 0 8px; }
.zh { margin: 0 0 32px; opacity: 0.8; }
dl { display: grid; grid-template-columns: max-content 1fr; gap: 8px 24px; margin: 0; font-size: 14px; }
dt { opacity: 0.6; text-transform: capitalize; }
dd { margin: 0; font-variant-numeric: tabular-nums; }
</style>
</head>
<body>
<main>
<p class="label">${escape(label)}</p>
<h1>${escape(statement.en)}</h1>
<p class="zh" lang="zh">${escape(statement.zh)}</p>
<dl>${rows}</dl>
</main>
</body>
</html>
`;
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

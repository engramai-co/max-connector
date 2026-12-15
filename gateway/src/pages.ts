import { acceptablePack, describe, type Localized } from "./contract";
import { ask } from "./hub";
import type { McpContext } from "./mcp";
import { escape, type Lang } from "./ui";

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
  quality?: "verified" | "partial" | "stale" | "unverified";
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

const fields = new Map(Object.entries({
  direct_weight: "直接持仓占比", lookthrough_weight: "穿透后占比", weight: "占比",
  direct_weight_after: "变动后直接持仓占比", lookthrough_weight_after: "变动后穿透占比",
  weight_change: "模拟交易占比", trade_size: "模拟交易占比", return_since_purchase: "持仓收益率",
  sector_weight: "行业占比", sector_weight_after: "变动后行业占比", country_weight: "国家或地区占比",
  country_weight_after: "变动后国家或地区占比", holdings: "直接持仓数", day_return: "当日收益率",
  classified_coverage: "分类覆盖率", coverage: "覆盖率", contribution: "贡献", contribution_today: "当日贡献",
  return: "收益率", matched_return: "同期收益率", benchmark_return: "基准收益率", max_drawdown: "最大回撤",
  difference: "差值", evaluated: "已评估交易数", sessions: "交易日数", favourable_fraction: "正向影响占比",
  start: "开始日期", end: "结束日期", date: "日期", as_of: "观察日期", last_trade: "最近交易日期", end_date: "结束日期",
}));

const quality = {
  partial: { en: "Partial coverage", zh: "数据覆盖不完整" },
  stale: { en: "Stale data", zh: "数据已过期" },
  unverified: { en: "Unverified", zh: "尚未核实" },
};

export async function evidencePage(id: string, context: McpContext, label: string, lang: Lang): Promise<Response> {
  const zh = lang === "zh";
  const page = (statement: Localized, rows: string, status: number) =>
    renderPage(label, statement[lang] || statement.en || statement.zh, rows, status, lang);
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
    return page(message, "", STATUS[reply.code] ?? 502);
  }
  if (!acceptablePack(reply.pack, "verify", context.grant)) {
    return page(describe("pack_rejected"), "", 502);
  }
  const pack = reply.pack as Pack;
  const fact = pack.facts?.find((item) => item.id === id);
  if (fact !== undefined) {
    const rows = [
      ...(fact.values ?? []).map((value) => {
        const name = (zh && fields.get(value.name)) || value.name.replaceAll("_", " ");
        return row(name, formatValue(value, lang));
      }),
      ...(fact.quality && fact.quality !== "verified" ? [row(zh ? "状态" : "Status", quality[fact.quality][lang])] : []),
      row(zh ? "截至时间" : "As of", fact.as_of),
      row(zh ? "来源" : "Source", fact.source),
      ...(pack.snapshot ? [row(zh ? "快照" : "Snapshot", pack.snapshot)] : []),
      row(zh ? "证据编号" : "Fact", `<code>${escape(fact.id)}</code>`, true),
    ];
    return page({ en: fact.text.en ?? "", zh: fact.text.zh ?? "" }, rows.join(""), 200);
  }
  const lead = pack.leads?.find((item) => item.id === id);
  if (lead !== undefined) {
    const rows = [
      row(zh ? "发布方" : "Publisher", lead.publisher),
      row(zh ? "发布时间" : "Published", lead.published_at),
      row(zh ? "证据编号" : "Fact", `<code>${escape(lead.id)}</code>`, true),
      row(zh ? "说明" : "Note", zh ? "新闻标题只是线索，无法证明价格变动的原因。" : "A headline alone cannot explain a price change."),
    ];
    return page({ en: lead.headline, zh: lead.headline }, rows.join(""), 200);
  }
  return page(describe("evidence_not_found"), "", 404);
}

function formatValue(value: Value, lang: Lang): string {
  const number = typeof value.value === "number" ? value.value : Number.NaN;
  const signed = (text: string, negative: boolean) => (negative ? `${MINUS}${text}` : text);
  switch (value.unit) {
    case "ratio":
      return signed(`${Math.abs(number * 100).toFixed(2)}%`, number < 0);
    case "percentage_points":
      return signed(`${Math.abs(number).toFixed(2)} ${lang === "zh" ? "个百分点" : "pp"}`, number < 0);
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

function renderPage(label: string, statement: string, rows: string, status: number, lang: Lang): Response {
  const html = `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Max Connect</title>
<style>
:root { color-scheme: light dark; font: 16px/1.5 -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif; }
body { margin: 0; padding: 48px 24px; }
main { max-width: 640px; margin: 0 auto; overflow-wrap: anywhere; }
.label { font-size: 13px; opacity: 0.6; margin: 0 0 24px; }
h1 { font-size: 22px; font-weight: 600; margin: 0 0 32px; }
dl { display: grid; grid-template-columns: fit-content(38%) minmax(0, 1fr); gap: 8px 20px; margin: 0; font-size: 14px; }
dt { opacity: 0.6; text-transform: capitalize; }
dd { margin: 0; font-variant-numeric: tabular-nums; }
</style>
</head>
<body>
<main>
<p class="label">${escape(label)}</p>
<h1>${escape(statement)}</h1>
<dl>${rows}</dl>
</main>
</body>
</html>
`;
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Language": lang,
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

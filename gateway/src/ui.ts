/** Page shell, strings in English and Chinese, and escaping for the website. */

export type Lang = "en" | "zh";

/** English unless the browser prefers Chinese. */
export function language(request: Request): Lang {
  const first = (request.headers.get("Accept-Language") ?? "").split(",")[0]?.trim().toLowerCase() ?? "";
  return first.startsWith("zh") ? "zh" : "en";
}

export function escape(text: string): string {
  return text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

const STRINGS = {
  en: {
    tagline: "Your Trading Max, in the AI agents you use.",
    signInTitle: "Sign in to Max Connect",
    signInLead: "Use a passkey to sign in or create an account. Your device will ask you to verify it’s you.",
    signIn: "Sign in with a passkey",
    newHere: "New to Max Connect?",
    createAccount: "Create an account",
    source: "Source code",
    cancelled: "Sign-in was cancelled.",
    verificationFailed: "Verify with your fingerprint, face or device PIN, then try again.",
    failed: "That did not work. Try again.",
    unsupported: "This browser does not support passkeys.",
    expired: "This page has expired. Start again.",
    signOut: "Sign out",
    // Device linking
    linkTitle: "Link Trading Max",
    linkLead: "Only continue if you started this link in Trading Max and both codes match.",
    linkReplaces: "This replaces {name}, linked on {date}, and disconnects all agents. Reconnect each agent to share this portfolio.",
    replace: "Replace linked machine",
    link: "Link",
    signInAndLink: "Sign in and link",
    createAndLink: "Create an account and link",
    cancel: "Cancel",
    linked: "Linked. You can go back to Trading Max.",
    linkCancelled: "Cancelled. Trading Max was not linked.",
    codeExpired: "This code has expired or was already used. Start again from Trading Max.",
    enterCode: "Enter the code that Trading Max shows.",
    continue: "Continue",
    // Consent
    allowTitle: "Allow {agent} to read your Trading Max?",
    publishedBy: "Published by {domain}.",
    unverified: "This agent registered itself, so its name is not verified.",
    sendsTo: "Access goes to {host}.",
    loopback: "This sends access to an app on this computer. Continue only if you just started connecting from it.",
    mayRead: "It may read",
    readBoth: "Portfolio and investment memory",
    readPortfolio: "Portfolio only",
    readMemory: "Investment memory only",
    readHint: "Portfolio: holdings, exposure, performance and events. Memory: your theses and notes.",
    drafting: "Let it draft notes for me to approve",
    precision: "Precision",
    ratios: "Ratios only (recommended)",
    ratiosHint: "Tickers, weights, returns and selected trade and event dates. No amounts or share quantities.",
    amounts: "Ratios and amounts",
    amountsHint: "Also values in your currency and numbers of shares.",
    askedAmounts: "{agent} asked for amounts.",
    recipient: "What it reads is sent to the provider of {agent} under its terms.",
    noOrders: "Max Connect never places orders, and agents never give buy or sell advice through it.",
    allow: "Allow",
    deny: "Deny",
    machineOnline: "{name} is online.",
    machineOffline: "{name} is offline. Open Trading Max to answer requests.",
    machineNone: "Trading Max is not linked yet. In Trading Max, open Settings, Connected AI, and choose Connect.",
    // Account
    tradingMax: "Trading Max",
    online: "Online",
    offlineSince: "Offline since {time}",
    offline: "Offline",
    linkedOn: "Linked {date}",
    unlink: "Unlink",
    notLinked: "Not linked. In Trading Max, open Settings, Connected AI, and choose Connect.",
    agents: "Connected agents",
    noAgents: "No agents yet. Add {url} to an agent as a connector.",
    lastUsed: "Last used {time}",
    neverUsed: "Not used yet",
    disconnect: "Disconnect",
    reconnectAmounts: "To share amounts, reconnect from the agent and approve amounts.",
    useRatios: "Ratios only",
    scopePortfolio: "Portfolio",
    scopeMemory: "Memory",
    scopeDraft: "Drafts",
    precisionRatios: "Ratios",
    precisionAmounts: "Amounts",
    yourEvidence: "Your Trading Max",
    calls: "Recent calls",
    noCalls: "No calls yet.",
    callTime: "Time",
    callAgent: "Agent",
    callTool: "Tool",
    callOutcome: "Outcome",
    // Errors
    errorTitle: "Something went wrong",
    notFound: "Not found.",
    startAgain: "Start again from the agent.",
  },
  zh: {
    tagline: "在你使用的 AI 里，读取你的 Trading Max。",
    signInTitle: "登录 Max Connect",
    signInLead: "用通行密钥登录或创建账户。设备会要求你验证身份。",
    signIn: "使用通行密钥登录",
    newHere: "第一次使用？",
    createAccount: "创建账户",
    source: "源代码",
    cancelled: "登录已取消。",
    verificationFailed: "请用指纹、面容或设备密码验证身份后重试。",
    failed: "没有成功，请重试。",
    unsupported: "这个浏览器不支持通行密钥。",
    expired: "页面已过期，请重新开始。",
    signOut: "退出登录",
    linkTitle: "连接 Trading Max",
    linkLead: "只有在你本人从 Trading Max 发起连接且两边的代码一致时才继续。",
    linkReplaces: "这会替换 {date} 连接的 {name}，并断开所有 AI。要分享这个投资组合，请逐一重新连接。",
    replace: "替换已连接的设备",
    link: "连接",
    signInAndLink: "登录并连接",
    createAndLink: "创建账户并连接",
    cancel: "取消",
    linked: "已连接，可以回到 Trading Max 了。",
    linkCancelled: "已取消，Trading Max 没有被连接。",
    codeExpired: "这个代码已过期或已使用，请在 Trading Max 中重新开始。",
    enterCode: "输入 Trading Max 显示的代码。",
    continue: "继续",
    allowTitle: "允许 {agent} 读取你的 Trading Max？",
    publishedBy: "发布者：{domain}。",
    unverified: "这个 AI 是自行注册的，名称未经验证。",
    sendsTo: "授权将发送到 {host}。",
    loopback: "授权将发送到这台电脑上的应用。只有在你刚从该应用发起连接时才继续。",
    mayRead: "可以读取",
    readBoth: "投资组合和投资记忆",
    readPortfolio: "只读投资组合",
    readMemory: "只读投资记忆",
    readHint: "投资组合：持仓、敞口、收益和事件。投资记忆：你的投资逻辑和笔记。",
    drafting: "允许它起草笔记，经我批准后生效",
    precision: "精度",
    ratios: "只给比例（推荐）",
    ratiosHint: "可读取证券代码、占比、收益率和部分交易与事件日期，不含金额和持仓数量。",
    amounts: "比例和金额",
    amountsHint: "还包括以你的货币计的金额和持股数量。",
    askedAmounts: "{agent} 请求了金额。",
    recipient: "它读取的内容会按 {agent} 提供方的条款发送给对方。",
    noOrders: "Max Connect 不会下单，AI 也不会通过它给出买卖建议。",
    allow: "允许",
    deny: "拒绝",
    machineOnline: "{name} 在线。",
    machineOffline: "{name} 已离线。打开 Trading Max 后即可回答。",
    machineNone: "Trading Max 尚未连接。请在 Trading Max 中打开 设置 → 已连接的 AI，然后选择 连接。",
    tradingMax: "Trading Max",
    online: "在线",
    offlineSince: "自 {time} 起离线",
    offline: "离线",
    linkedOn: "{date} 连接",
    unlink: "断开",
    notLinked: "尚未连接。请在 Trading Max 中打开 设置 → 已连接的 AI，然后选择 连接。",
    agents: "已连接的 AI",
    noAgents: "还没有连接 AI。在 AI 中把 {url} 添加为连接器。",
    lastUsed: "上次使用 {time}",
    neverUsed: "尚未使用",
    disconnect: "断开",
    reconnectAmounts: "如需分享金额，请从 AI 重新连接并授权读取金额。",
    useRatios: "只给比例",
    scopePortfolio: "投资组合",
    scopeMemory: "投资记忆",
    scopeDraft: "起草",
    precisionRatios: "比例",
    precisionAmounts: "金额",
    yourEvidence: "你的 Trading Max",
    calls: "最近调用",
    noCalls: "还没有调用。",
    callTime: "时间",
    callAgent: "AI",
    callTool: "工具",
    callOutcome: "结果",
    errorTitle: "出了点问题",
    notFound: "未找到。",
    startAgain: "请从 AI 中重新开始。",
  },
} as const;

export type Key = keyof (typeof STRINGS)["en"];

/** A string in the page's language, with {placeholders} filled. Escape before rendering. */
export function t(lang: Lang, key: Key, values: Record<string, string> = {}): string {
  return STRINGS[lang][key].replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? "");
}

/** Escaped string, ready for HTML. */
export function h(lang: Lang, key: Key, values: Record<string, string> = {}): string {
  return escape(t(lang, key, values));
}

export function formatTime(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export function formatDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

const CSS = `
:root { color-scheme: light dark; --fg: #1d1d1f; --muted: #6e6e73; --line: rgba(0,0,0,.1); --bg: #fff;
  --accent: #0a66ff; --danger: #c0352b; --warn: rgba(255,170,0,.14);
  font: 15px/1.5 -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif; }
@media (prefers-color-scheme: dark) { :root { --fg: #f5f5f7; --muted: #a1a1a6; --line: rgba(255,255,255,.14);
  --bg: #1c1c1e; --accent: #4c8dff; --danger: #ff6b5e; } }
body { margin: 0; padding: 40px 20px 64px; background: var(--bg); color: var(--fg); }
main { max-width: 520px; margin: 0 auto; }
.brand { font-size: 13px; font-weight: 600; color: var(--muted); margin: 0 0 28px; }
h1 { font-size: 22px; font-weight: 600; line-height: 1.3; margin: 0 0 8px; }
h2 { font-size: 13px; font-weight: 600; color: var(--muted); margin: 32px 0 6px; }
p { margin: 0 0 12px; }
.muted, .meta { color: var(--muted); }
.meta { font-size: 13px; }
.code { font: 600 30px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .08em; margin: 20px 0; }
.list { border-top: 1px solid var(--line); }
.row { display: flex; justify-content: space-between; align-items: center; gap: 16px; padding: 12px 0;
  border-bottom: 1px solid var(--line); }
.row form { margin: 0; flex-shrink: 0; }
fieldset { border: 0; padding: 0; margin: 0; }
fieldset + fieldset { margin-top: 8px; }
legend { font-size: 13px; font-weight: 600; color: var(--muted); padding: 0; margin: 28px 0 6px; }
label.choice { display: flex; gap: 10px; align-items: flex-start; padding: 10px 0; border-bottom: 1px solid var(--line); }
label.choice input { margin-top: 4px; }
label.choice small { display: block; color: var(--muted); font-size: 13px; }
.actions { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 24px; }
.actions.tight { margin-top: 0; gap: 8px; flex-direction: column; align-items: stretch; }
.actions.tight button { width: 100%; }
button { font: inherit; font-weight: 500; padding: 9px 16px; border-radius: 8px; border: 1px solid var(--line);
  background: transparent; color: var(--fg); cursor: pointer; white-space: nowrap; }
button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
button.quiet { border-color: transparent; color: var(--accent); padding-left: 0; padding-right: 0; }
button.danger { color: var(--danger); }
button:disabled { opacity: .5; cursor: default; }
input[type=text] { font: 600 20px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .08em;
  padding: 8px 10px; border-radius: 8px; border: 1px solid var(--line); background: transparent; color: var(--fg);
  width: 12ch; text-transform: uppercase; }
.status { min-height: 1.5em; margin-top: 12px; font-size: 14px; color: var(--danger); }
.note { font-size: 13px; color: var(--muted); margin-top: 24px; }
.warn { padding: 10px 12px; border-radius: 8px; background: var(--warn); font-size: 14px; margin: 12px 0; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th, td { text-align: left; font-weight: normal; padding: 6px 8px 6px 0; border-bottom: 1px solid var(--line); }
th { color: var(--muted); }
a { color: var(--accent); }
`;

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'unsafe-inline'",
  "connect-src 'self'",
  "img-src 'self' data:",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

export interface PageOptions {
  status?: number;
  headers?: Headers;
  /** Restrict where forms may post. Off for the consent page, which redirects to the agent. */
  formAction?: boolean;
  /** The small brand line above the page; off where the heading already says Max Connect. */
  brand?: boolean;
}

export function page(lang: Lang, title: string, body: string, options: PageOptions = {}): Response {
  const html = `<!doctype html>
<html lang="${lang === "zh" ? "zh-Hans" : "en"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escape(title)} · Max Connect</title>
<style>${CSS}</style>
<script src="/static/connect.js" defer></script>
</head>
<body>
<main>
${options.brand === false ? "" : `<p class="brand">Max Connect</p>`}
${body}
</main>
</body>
</html>
`;
  const headers = new Headers(options.headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.append("Content-Security-Policy", options.formAction === false ? CSP : `${CSP}; form-action 'self'`);
  headers.set("Cache-Control", "no-store");
  // Not no-referrer: browsers then send "Origin: null" with form posts, which the
  // same-origin check on every post would refuse.
  headers.set("Referrer-Policy", "same-origin");
  headers.set("X-Content-Type-Options", "nosniff");
  if (!headers.has("X-Frame-Options")) headers.set("X-Frame-Options", "DENY");
  return new Response(html, { status: options.status ?? 200, headers });
}

/** Status text the browser script fills in, in the page's language. */
export function status(lang: Lang): string {
  return `<p class="status" role="status" data-status data-cancelled="${h(lang, "cancelled")}" data-verification="${h(lang, "verificationFailed")}" data-failed="${h(lang, "failed")}" data-unsupported="${h(lang, "unsupported")}" data-expired="${h(lang, "expired")}"></p>`;
}

/** A button that runs passkey and approval steps in the browser, then goes to \`next\`. */
export function stepButton(
  label: string,
  steps: string,
  options: { primary?: boolean; next?: string; data?: Record<string, string>; className?: string } = {},
): string {
  const data = Object.entries(options.data ?? {})
    .map(([key, value]) => ` data-${key}="${escape(value)}"`)
    .join("");
  const className = options.className ?? (options.primary ? "primary" : "");
  return `<button type="button"${className ? ` class="${className}"` : ""} data-steps="${escape(steps)}"${options.next ? ` data-next="${escape(options.next)}"` : ""}${data}>${escape(label)}</button>`;
}

export function errorPage(lang: Lang, message: string, status: number): Response {
  return page(lang, t(lang, "errorTitle"), `<h1>${h(lang, "errorTitle")}</h1><p>${escape(message)}</p>`, { status });
}

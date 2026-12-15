import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import eventsExample from "../../contract/examples/events.json";
import holdingExample from "../../contract/examples/holding.json";
import { LINK } from "../src/contract";

const ORIGIN = "https://connect.test";
const HELLO = {
  type: "hello",
  protocol: LINK.protocol,
  contract: LINK.contract,
  app: "trading-max/1.97.0",
  tools: ["brief", "holding", "verify", "draft_thesis"],
  concurrency: 4,
};

interface Received {
  type: string;
  id: string;
  tool: string;
  arguments: Record<string, unknown>;
  grant: { agent: string; scopes: string[]; disclosure: string };
  deadline_ms: number;
  idempotency_key?: string;
}

interface ToolResult {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown> & { error?: { code: string; message: { en: string } } };
}

function pack(tool: string, overrides: Record<string, unknown> = {}) {
  return { ...structuredClone(holdingExample), tool, ...overrides };
}

async function rpc(path: string, method: string, params: unknown = {}, token?: string) {
  return exports.default.fetch(`${ORIGIN}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

async function callTool(path: string, name: string, args: Record<string, unknown> = {}, token?: string) {
  const response = await rpc(path, "tools/call", { name, arguments: args }, token);
  expect(response.status).toBe(200);
  return ((await response.json()) as { result: ToolResult }).result;
}

/** Plays Trading Max's side of the link. */
async function machine(token = "machine-demo", hello: object = HELLO) {
  const response = await exports.default.fetch(`${ORIGIN}/link`, {
    headers: { Upgrade: "websocket", Authorization: `Bearer ${token}` },
  });
  const socket = response.webSocket;
  if (!socket) throw new Error(`link refused with ${response.status}`);
  socket.accept();
  const queue: string[] = [];
  const waiting: ((message: string) => void)[] = [];
  let closed: { code: number; reason: string } | null = null;
  const closeWaiters: ((value: { code: number; reason: string }) => void)[] = [];
  socket.addEventListener("message", (event: MessageEvent) => {
    const data = String(event.data);
    const next = waiting.shift();
    if (next) next(data);
    else queue.push(data);
  });
  socket.addEventListener("close", (event: CloseEvent) => {
    closed = { code: event.code, reason: event.reason };
    for (const resolve of closeWaiters.splice(0)) resolve(closed);
  });
  const next = () =>
    new Promise<string>((resolve) => {
      const queued = queue.shift();
      if (queued !== undefined) resolve(queued);
      else waiting.push(resolve);
    });
  socket.send(JSON.stringify(hello));
  return {
    socket,
    next,
    closed: () =>
      new Promise<{ code: number; reason: string }>((resolve) => {
        if (closed) resolve(closed);
        else closeWaiters.push(resolve);
      }),
    /** Answer the next call; return null to stay silent. */
    async answer(reply: (call: Received) => Record<string, unknown> | null): Promise<Received> {
      const call = JSON.parse(await next()) as Received;
      const answer = reply(call);
      if (answer) socket.send(JSON.stringify({ id: call.id, ...answer }));
      return call;
    },
  };
}

async function linked(token = "machine-demo") {
  const connection = await machine(token);
  expect(JSON.parse(await connection.next())).toMatchObject({ type: "welcome", heartbeat_seconds: 20 });
  return connection;
}

describe("MCP", () => {
  it("initialises with instructions that forbid advice", async () => {
    const response = await rpc("/demo/mcp", "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    const body = (await response.json()) as { result: { serverInfo: { name: string }; instructions: string } };
    expect(body.result.serverInfo.name).toBe("max-connect");
    expect(body.result.instructions).toContain("Never tell the user to buy or sell");
  });

  it("lists every tool for the demo and only granted tools for an agent", async () => {
    const demo = (await (await rpc("/demo/mcp", "tools/list")).json()) as { result: { tools: { name: string }[] } };
    expect(demo.result.tools).toHaveLength(10);
    const agent = (await (await rpc("/mcp", "tools/list", {}, "agent-ratios")).json()) as {
      result: { tools: { name: string }[] };
    };
    expect(agent.result.tools.map((tool) => tool.name)).not.toContain("draft_thesis");
    expect(agent.result.tools).toHaveLength(9);
  });

  it("asks agents without a token to sign in", async () => {
    const response = await rpc("/mcp", "tools/list");
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain("Bearer");
  });

  it("refuses a tool outside the agent's scopes without asking the machine", async () => {
    const result = await callTool("/mcp", "draft_thesis", { ticker: "AMD" }, "agent-ratios");
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.error?.code).toBe("scope_denied");
  });

  it("rejects an unknown tool as a protocol error", async () => {
    const response = await rpc("/demo/mcp", "tools/call", { name: "place_order", arguments: {} });
    const body = (await response.json()) as { error?: { code: number } };
    expect(body.error?.code).toBe(-32602);
  });
});

describe("link", () => {
  it("refuses an unknown machine credential", async () => {
    const response = await exports.default.fetch(`${ORIGIN}/link`, {
      headers: { Upgrade: "websocket", Authorization: "Bearer nope" },
    });
    expect(response.status).toBe(401);
  });

  it("answers heartbeats", async () => {
    const connection = await linked();
    connection.socket.send(LINK.ping);
    expect(await connection.next()).toBe(LINK.pong);
    connection.socket.close(1000);
  });

  it("routes a call to the machine and returns its pack", async () => {
    const connection = await linked();
    const pending = callTool("/demo/mcp", "holding", { ticker: "AMD" });
    const call = await connection.answer((received) => ({ type: "result", pack: pack(received.tool) }));
    expect(call).toMatchObject({ type: "call", tool: "holding", arguments: { ticker: "AMD" } });
    expect(call.grant).toMatchObject({ agent: "demo", disclosure: "ratios" });
    expect(call.idempotency_key).toBeUndefined();
    const result = await pending;
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ tool: "holding", disclosure: "ratios" });
    connection.socket.close(1000);
  });

  it("passes machine errors through with their message", async () => {
    const connection = await linked();
    const pending = callTool("/demo/mcp", "holding", { ticker: "TSLA" });
    await connection.answer(() => ({ type: "error", code: "not_held" }));
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.error?.code).toBe("not_held");
    expect(result.content[0]?.text).toContain("not in the selected accounts");
    connection.socket.close(1000);
  });

  it("withholds a pack that would leak amounts", async () => {
    const connection = await linked();
    const leaky = pack("holding");
    leaky.facts[0]?.values.push({ name: "value", unit: "money", value: 1000, currency: "GBP" } as never);
    const pending = callTool("/demo/mcp", "holding", { ticker: "AMD" });
    await connection.answer(() => ({ type: "result", pack: leaky }));
    expect((await pending).structuredContent?.error?.code).toBe("pack_rejected");
    const pendingWrongPrecision = callTool("/demo/mcp", "holding", { ticker: "AMD" });
    await connection.answer(() => ({ type: "result", pack: pack("holding", { disclosure: "amounts" }) }));
    expect((await pendingWrongPrecision).structuredContent?.error?.code).toBe("pack_rejected");
    connection.socket.close(1000);
  });

  it("withholds unrecognized errors and private detail from a machine", async () => {
    const connection = await linked();
    for (const code of ["private-error", "constructor", "invalid_arguments"]) {
      const pending = callTool("/demo/mcp", "brief");
      await connection.answer(() => ({ type: "error", code, detail: "private-detail" }));
      const result = await pending;
      expect(result.structuredContent?.error?.code).toBe(code === "invalid_arguments" ? code : "internal_error");
      expect(JSON.stringify(result)).not.toContain("private-");
    }
    connection.socket.close(1000);
  });

  it("gives amounts only to an agent granted them", async () => {
    const connection = await linked("machine-acct");
    const pending = callTool("/mcp", "holding", { ticker: "AMD" }, "agent-amounts");
    const call = await connection.answer(() => {
      const withAmounts = pack("holding", { disclosure: "amounts" });
      withAmounts.facts[0]?.values.push({ name: "value", unit: "money", value: 1000, currency: "GBP" } as never);
      return { type: "result", pack: withAmounts };
    });
    expect(call.grant).toMatchObject({ disclosure: "amounts" });
    expect(call.grant.scopes).toContain("amounts.read");
    expect((await pending).isError).toBeFalsy();
    connection.socket.close(1000);
  });

  it("marks a draft with the same idempotency key when it is retried", async () => {
    const connection = await linked();
    const draft = { ticker: "AMD", title: "Accelerators", thesis: "Demand keeps growing." };
    const first = callTool("/demo/mcp", "draft_thesis", draft);
    const firstCall = await connection.answer((received) => ({ type: "result", pack: pack(received.tool) }));
    await first;
    const again = callTool("/demo/mcp", "draft_thesis", { thesis: draft.thesis, title: draft.title, ticker: "AMD" });
    const againCall = await connection.answer((received) => ({ type: "result", pack: pack(received.tool) }));
    await again;
    expect(firstCall.idempotency_key).toMatch(/^w_[0-9a-f]{40}$/);
    expect(againCall.idempotency_key).toBe(firstCall.idempotency_key);
    connection.socket.close(1000);
  });

  it("reports a silent machine as past its deadline", async () => {
    const connection = await linked();
    const pending = callTool("/demo/mcp", "brief");
    const call = await connection.answer(() => null);
    expect(call.deadline_ms).toBe(400);
    expect((await pending).structuredContent?.error?.code).toBe("deadline_exceeded");
    connection.socket.close(1000);
  });

  it("says when the machine was last online", async () => {
    const connection = await linked("machine-acct");
    connection.socket.close(1000);
    await connection.closed();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const result = await callTool("/mcp", "brief", {}, "agent-ratios");
    expect(result.structuredContent?.error?.code).toBe("machine_offline");
    expect(result.content[0]?.text).toMatch(/last online at \d{4}-\d{2}-\d{2}T/);
  });

  it("replaces an older connection from the same account", async () => {
    const first = await linked();
    const second = await linked();
    expect((await first.closed()).code).toBe(LINK.close_codes.replaced);
    second.socket.close(1000);
  });

  it("closes an outdated machine and says so to agents", async () => {
    const connection = await machine("machine-acct", { ...HELLO, protocol: "max.link.v9" });
    expect((await connection.closed()).code).toBe(LINK.close_codes.machine_outdated);
    const result = await callTool("/mcp", "brief", {}, "agent-ratios");
    expect(result.structuredContent?.error?.code).toBe("machine_outdated");
    const fresh = await linked("machine-acct");
    fresh.socket.close(1000);
  });
});

describe("demo evidence", () => {
  it("uses the reader's language and shows a warning for an old observation", async () => {
    const connection = await linked();
    const fact = { ...holdingExample.facts[0]!, quality: "stale" };
    const pending = exports.default.fetch(`${ORIGIN}/demo/e/${fact.id}`, {
      headers: { "Accept-Language": "zh-CN, en;q=0.9" },
    });
    await connection.answer(() => ({ type: "result", pack: pack("verify", { facts: [fact] }) }));
    const response = await pending;
    expect(response.headers.get("Content-Language")).toBe("zh");
    const html = await response.text();
    expect(html).toContain(`<h1>${fact.text.zh}</h1>`);
    expect(html).toContain("直接持仓占比");
    expect(html).toContain("截至时间");
    expect(html).toContain("数据已过期");
    expect(html).not.toContain(fact.text.en);
    connection.socket.close(1000);
  });

  it("selects the exact fact or lead and never substitutes another result", async () => {
    const connection = await linked();
    const lookup = async (id: string) => {
      const pending = exports.default.fetch(`${ORIGIN}/demo/e/${id}`);
      await connection.answer(() => ({ type: "result", pack: pack("verify", { leads: eventsExample.leads }) }));
      const response = await pending;
      return { status: response.status, html: await response.text() };
    };
    const fact = await lookup(holdingExample.facts[1]!.id);
    expect(fact.status).toBe(200);
    expect(fact.html).toContain(holdingExample.facts[1]!.text.en);
    expect(fact.html).not.toContain(holdingExample.facts[0]!.text.en);
    const lead = await lookup(eventsExample.leads[0]!.id);
    expect(lead.status).toBe(200);
    expect(lead.html).toContain(eventsExample.leads[0]!.headline);
    expect(lead.html).not.toContain(holdingExample.facts[0]!.text.en);
    const missing = await lookup("ev_unknown");
    expect(missing.status).toBe(404);
    expect(missing.html).not.toContain("AMD");
    connection.socket.close(1000);
  });

  it("shows the fact behind a link", async () => {
    const connection = await linked();
    const id = holdingExample.facts[0]?.id ?? "";
    const pending = exports.default.fetch(`${ORIGIN}/demo/e/${id}`);
    const call = await connection.answer((received) => ({
      type: "result",
      pack: { ...pack("verify"), facts: [holdingExample.facts[0]] },
      ...(received.tool === "verify" ? {} : { unexpected: true }),
    }));
    expect(call).toMatchObject({ tool: "verify", arguments: { id } });
    const response = await pending;
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    const html = await response.text();
    expect(html).toContain("AMD is 6.2% of invested assets directly");
    expect(html).toContain("Synthetic demo");
    connection.socket.close(1000);
  });

  it("explains a missing fact", async () => {
    const connection = await linked();
    const pending = exports.default.fetch(`${ORIGIN}/demo/e/ev_000000000000`);
    await connection.answer(() => ({ type: "error", code: "evidence_not_found" }));
    expect((await pending).status).toBe(404);
    connection.socket.close(1000);
  });
});

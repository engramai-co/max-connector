import { agentAccess, machineAccount } from "./auth";
import type { Grant } from "./contract";
import type { Env } from "./env";
import { ACCOUNT_HEADER, AccountHub } from "./hub";
import { handleMcp, type McpContext } from "./mcp";
import { evidencePage } from "./pages";

export { AccountHub };

/** What anyone may read from the public demo: synthetic facts at ratio precision. */
const DEMO_GRANT: Grant = {
  agent: "demo",
  agent_name: "Public demo",
  scopes: ["portfolio.read", "memory.read", "memory.draft"],
  disclosure: "ratios",
};

const EVIDENCE = /^\/demo\/e\/(ev_[0-9a-z]{4,40})$/;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    switch (pathname) {
      case "/healthz":
        return new Response("ok\n");
      case "/link":
        return link(request, env);
      case "/demo/mcp":
        return handleMcp(request, context(env, env.DEMO_ACCOUNT, DEMO_GRANT));
      case "/mcp": {
        const access = await agentAccess(request, env);
        if (access === null) {
          return new Response("Sign in to connect this agent.\n", {
            status: 401,
            headers: { "WWW-Authenticate": 'Bearer realm="Max Connect", error="invalid_token"' },
          });
        }
        return handleMcp(request, context(env, access.account, access.grant));
      }
    }
    const evidence = EVIDENCE.exec(pathname);
    if (evidence?.[1] && request.method === "GET") {
      return evidencePage(evidence[1], context(env, env.DEMO_ACCOUNT, DEMO_GRANT), "Synthetic demo · 合成数据演示");
    }
    if (pathname === "/") {
      return new Response("Max Connect: https://github.com/engramai-co/max-connector\n");
    }
    return new Response("Not found.\n", { status: 404 });
  },
} satisfies ExportedHandler<Env>;

function context(env: Env, account: string, grant: Grant): McpContext {
  return {
    hub: env.HUBS.get(env.HUBS.idFromName(account)),
    grant,
    deadlineMs: Number(env.CALL_DEADLINE_MS) || 15_000,
  };
}

/** Trading Max opens the link; nothing on the machine listens. */
async function link(request: Request, env: Env): Promise<Response> {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return new Response("Expected a WebSocket upgrade.\n", { status: 426 });
  }
  const account = await machineAccount(request, env);
  if (account === null) return new Response("Unknown or revoked machine credential.\n", { status: 401 });
  const forwarded = new Request(request);
  forwarded.headers.set(ACCOUNT_HEADER, account);
  forwarded.headers.delete("Authorization");
  return env.HUBS.get(env.HUBS.idFromName(account)).fetch(forwarded);
}

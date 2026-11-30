/** The MCP endpoint for agents the user connected with OAuth. */
import { activeAgent, recordCall } from "./accounts";
import type { AgentAccess } from "./auth";
import type { Grant } from "./contract";
import type { Env } from "./env";
import { allowed } from "./limits";
import { handleMcp } from "./mcp";

/** What a grant carries: the account and the agent row that decides its access. */
export interface AgentProps {
  account: string;
  agent: string;
}

type Props = AgentProps | AgentAccess;

export const agentApi = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext<Props>): Promise<Response> {
    const props = ctx.props;
    const hub = env.HUBS.get(env.HUBS.idFromName(props.account));
    const deadlineMs = Number(env.CALL_DEADLINE_MS) || 15_000;
    if ("grant" in props) {
      // A development token: tests and local development only.
      return handleMcp(request, { hub, grant: props.grant, deadlineMs });
    }
    const agent = await activeAgent(env.DB, props.agent);
    if (agent === null || agent.account_id !== props.account) return disconnected(env);
    const grant: Grant = {
      agent: agent.id,
      agent_name: agent.name.slice(0, 128) || "Agent",
      scopes: agent.scopes,
      disclosure: agent.disclosure,
    };
    return handleMcp(request, {
      hub,
      grant,
      deadlineMs,
      limit: () => allowed(env.AGENT_LIMIT, agent.id),
      record: (tool, outcome, ms) =>
        ctx.waitUntil(recordCall(env.DB, { account: props.account, agent: agent.id, tool, outcome, ms })),
    });
  },
};

/** The user disconnected this agent: ask it to connect again. */
function disconnected(env: Env): Response {
  const metadata = `${env.PUBLIC_ORIGIN}/.well-known/oauth-protected-resource/mcp`;
  return new Response("This agent was disconnected from Trading Max. Connect it again.\n", {
    status: 401,
    headers: {
      "WWW-Authenticate": `Bearer realm="OAuth", error="invalid_token", error_description="The agent was disconnected", resource_metadata="${metadata}"`,
    },
  });
}

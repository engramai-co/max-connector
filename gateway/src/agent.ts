import { OAuthError, type OAuthResourceContext, type TokenExchangeCallbackOptions } from "@cloudflare/workers-oauth-provider";

import { activeAgent, recordCall } from "./accounts";
import type { AgentAccess } from "./auth";
import { effectiveDisclosure, validScopes, type Grant } from "./contract";
import type { Env } from "./env";
import { allowed } from "./limits";
import { handleMcp } from "./mcp";

export interface AgentProps {
  account: string;
  agent: string;
}

type Props = AgentProps | AgentAccess;

async function currentAccess(
  env: Env,
  props: AgentProps,
  { userId, clientId }: { userId?: string; clientId?: string },
  tokenScopes: string[],
) {
  if (!props || typeof props.agent !== "string" || userId !== props.account || !validScopes(tokenScopes)) return null;
  const agent = await activeAgent(env.DB, props.agent);
  if (agent === null || agent.account_id !== userId || agent.client_id !== clientId) return null;
  const scopes = agent.scopes.filter((scope) => tokenScopes.includes(scope));
  const disclosure = effectiveDisclosure({ scopes, disclosure: agent.disclosure });
  const grant: Grant = {
    agent: agent.id,
    agent_name: agent.name.slice(0, 128) || "Agent",
    scopes: scopes.filter((scope) => scope !== "amounts.read" || disclosure === "amounts"),
    disclosure,
  };
  return { grant, machine: agent.machine };
}

export async function issueToken(options: TokenExchangeCallbackOptions<Env>) {
  const access = await currentAccess(options.env, options.props, options, options.requestedScope);
  if (!access) throw new OAuthError("invalid_grant", { description: "Reconnect this agent to Trading Max." });
  if (!access.grant.scopes.length) throw new OAuthError("invalid_scope", { description: "No requested scope is active." });
  return { accessTokenScope: access.grant.scopes };
}

export const agentApi = {
  async fetch(request: Request, env: Env, ctx: OAuthResourceContext<Props>): Promise<Response> {
    const { props, auth } = ctx;
    const hub = env.HUBS.get(env.HUBS.idFromName(props.account));
    const deadlineMs = Number(env.CALL_DEADLINE_MS) || 15_000;
    if ("grant" in props) {
      if (!env.DEV_AGENT_TOKENS || auth.userId !== undefined) return disconnected(env);
      return handleMcp(request, { hub, grant: props.grant, deadlineMs });
    }
    const access = await currentAccess(env, props, auth, auth.scope);
    if (!access) return disconnected(env);
    return handleMcp(request, {
      hub,
      ...access,
      deadlineMs,
      limit: () => allowed(env.AGENT_LIMIT, props.agent),
      record: (tool, outcome, ms) =>
        ctx.waitUntil(recordCall(env.DB, { account: props.account, agent: props.agent, tool, outcome, ms })),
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

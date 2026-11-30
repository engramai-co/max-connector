import { OAuthProvider } from "@cloudflare/workers-oauth-provider";

import { sweep } from "./accounts";
import { agentApi } from "./agent";
import { devAgent } from "./auth";
import { SCOPES } from "./authorize";
import type { Env } from "./env";
import { AccountHub } from "./hub";
import { site } from "./site";

export { AccountHub };

const DAY = 24 * 60 * 60;
const providers = new Map<string, OAuthProvider<Env>>();

/**
 * One OAuth provider per public origin: it serves the authorization metadata, client
 * registration and tokens, checks access tokens on /mcp and hands everything else to the site.
 */
function oauth(origin: string): OAuthProvider<Env> {
  let provider = providers.get(origin);
  if (provider === undefined) {
    const resource = `${origin}/mcp`;
    provider = new OAuthProvider<Env>({
      apiRoute: "/mcp",
      apiHandler: agentApi as never,
      defaultHandler: site as never,
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/token",
      clientRegistrationEndpoint: "/register",
      scopesSupported: SCOPES,
      resourceMetadata: { resource, resource_name: "Trading Max" },
      accessTokenTTL: 60 * 60,
      // A connection lasts while the agent uses it at least once a month.
      refreshTokenTTL: 30 * DAY,
      refreshTokenIdleTTL: 30 * DAY,
      clientIdMetadataDocumentEnabled: true,
      resolveExternalToken: async ({ token, env }) => {
        const access = await devAgent(token, env);
        return access ? { props: access, audience: resource } : null;
      },
      onError: ({ code, status, internal }) => {
        console.warn(JSON.stringify({ event: "oauth_error", code, status, reason: internal.reason }));
      },
    });
    providers.set(origin, provider);
  }
  return provider;
}

export default {
  fetch(request, env, ctx) {
    return oauth(env.PUBLIC_ORIGIN).fetch(request, env, ctx);
  },
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(Promise.all([sweep(env.DB), oauth(env.PUBLIC_ORIGIN).purgeExpiredData(env)]));
  },
} satisfies ExportedHandler<Env>;

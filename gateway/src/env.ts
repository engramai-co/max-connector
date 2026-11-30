import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

import type { AccountHub } from "./hub";

interface Bindings {
  HUBS: DurableObjectNamespace<AccountHub>;
  /** Accounts, passkeys, machines, device codes, agents and call records. */
  DB: D1Database;
  /** OAuth clients, grants and tokens, managed by the Workers OAuth provider. */
  OAUTH_KV: KVNamespace;
  /** Calls per agent per minute. */
  AGENT_LIMIT?: RateLimit;
  /** Demo calls per address per minute. */
  DEMO_LIMIT?: RateLimit;
  /** The origin agents and browsers use, such as https://connect.tradingmax.engramai.co. */
  PUBLIC_ORIGIN: string;
  /** The passkey relying party: the origin's host or a parent domain of it. */
  PASSKEY_RP_ID?: string;
  /** Signs session and challenge cookies. A secret. */
  SESSION_SECRET: string;
  /** The account the public demo reads from. */
  DEMO_ACCOUNT: string;
  /** How long an agent call may wait for Trading Max. */
  CALL_DEADLINE_MS: string;
  /** JSON map from the SHA-256 of a machine token to its account: the demo machine and tests. */
  MACHINE_TOKENS?: string;
  /** JSON map from the SHA-256 of an agent token to its grant: tests and local development only. */
  DEV_AGENT_TOKENS?: string;
}

export interface Env extends Bindings {
  /** Added by the OAuth provider for every handler it calls. */
  OAUTH_PROVIDER: OAuthHelpers;
}

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import("./index");
      durableNamespaces: "AccountHub";
    }
    interface Env extends Bindings {}
  }
}

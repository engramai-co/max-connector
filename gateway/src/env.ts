import type { AccountHub } from "./hub";

export interface Env {
  HUBS: DurableObjectNamespace<AccountHub>;
  /** The account the public demo reads from. */
  DEMO_ACCOUNT: string;
  /** How long an agent call may wait for Trading Max. */
  CALL_DEADLINE_MS: string;
  /** JSON map from the SHA-256 of a machine token to its account. Replaced by #22. */
  MACHINE_TOKENS?: string;
  /** JSON map from the SHA-256 of an agent token to its grant. Replaced by OAuth in #10. */
  DEV_AGENT_TOKENS?: string;
}

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import("./index");
      durableNamespaces: "AccountHub";
    }
    interface Env {
      HUBS: DurableObjectNamespace<AccountHub>;
      DEMO_ACCOUNT: string;
      CALL_DEADLINE_MS: string;
      MACHINE_TOKENS?: string;
      DEV_AGENT_TOKENS?: string;
    }
  }
}

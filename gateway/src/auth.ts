import { machineByCredential } from "./accounts";
import { effectiveDisclosure, validScopes, type Grant } from "./contract";
import type { Env } from "./env";
import { sha256Hex } from "./util";

/**
 * Bearer credentials. Machines link through device authorization and present
 * `mc_` credentials kept as hashes in D1. Static token tables, configured only as
 * SHA-256 digests, serve the demo machine, tests and local development.
 */

export function bearer(request: Request): string | null {
  const header = request.headers.get("Authorization") ?? "";
  const match = /^Bearer[\t ]+([^\s,]+)$/i.exec(header);
  return match?.[1] ?? null;
}

function table<T>(json: string | undefined): Record<string, T> {
  if (!json) return {};
  try {
    return JSON.parse(json) as Record<string, T>;
  } catch {
    console.error(JSON.stringify({ event: "token_table_invalid" }));
    return {};
  }
}

export interface MachineIdentity {
  account: string;
  /** The linked machine; absent for machines in MACHINE_TOKENS, such as the demo. */
  machine?: string;
}

export async function machineIdentity(request: Request, env: Env): Promise<MachineIdentity | null> {
  const token = bearer(request);
  if (token === null) return null;
  const hash = await sha256Hex(token);
  if (token.startsWith("mc_")) {
    const row = await machineByCredential(env.DB, hash);
    return row ? { account: row.account_id, machine: row.id } : null;
  }
  const account = table<string>(env.MACHINE_TOKENS)[hash];
  return account ? { account } : null;
}

export interface AgentAccess {
  account: string;
  grant: Grant;
}

/** A development agent token from DEV_AGENT_TOKENS. Never configured in production. */
export async function devAgent(token: string, env: Env): Promise<AgentAccess | null> {
  if (!env.DEV_AGENT_TOKENS) return null;
  const entry = table<Grant & { account: string }>(env.DEV_AGENT_TOKENS)[await sha256Hex(token)];
  if (!entry || !validScopes(entry.scopes)) return null;
  const { account, ...grant } = entry;
  grant.disclosure = effectiveDisclosure(grant);
  return { account, grant };
}

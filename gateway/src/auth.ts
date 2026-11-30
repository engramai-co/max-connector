import type { Grant } from "./contract";
import type { Env } from "./env";

/**
 * Static tokens for Phase 1 dogfooding. Machines move to device authorization
 * (#22) and agents to OAuth (#10). Only SHA-256 digests are configured.
 */

export function bearer(request: Request): string | null {
  const header = request.headers.get("Authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1] ?? null;
}

export async function digest(token: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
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

export async function machineAccount(request: Request, env: Env): Promise<string | null> {
  const token = bearer(request);
  if (token === null) return null;
  return table<string>(env.MACHINE_TOKENS)[await digest(token)] ?? null;
}

export interface AgentAccess {
  account: string;
  grant: Grant;
}

export async function agentAccess(request: Request, env: Env): Promise<AgentAccess | null> {
  const token = bearer(request);
  if (token === null) return null;
  const entry = table<Grant & { account: string }>(env.DEV_AGENT_TOKENS)[await digest(token)];
  if (!entry) return null;
  const { account, ...grant } = entry;
  return { account, grant };
}

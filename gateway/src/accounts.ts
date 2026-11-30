/** Accounts, passkeys, linked machines, device codes, connected agents and call records in D1. */
import type { Disclosure, Scope } from "./contract";
import { randomId } from "./util";

export interface PasskeyRow {
  id: string;
  account_id: string;
  public_key: ArrayBuffer;
  counter: number;
  transports: string | null;
}

export interface DeviceCodeRow {
  device_code_hash: string;
  user_code: string;
  client_id: string;
  machine_name: string;
  app: string;
  account_id: string | null;
  status: "pending" | "approved" | "denied" | "used";
  expires_at: number;
  polled_at: number | null;
}

export interface MachineRow {
  id: string;
  account_id: string;
  name: string;
  app: string;
  created_at: number;
}

export interface AgentRow {
  id: string;
  account_id: string;
  client_id: string;
  name: string;
  domain: string | null;
  redirect_host: string;
  scopes: Scope[];
  disclosure: Disclosure;
  created_at: number;
  last_used_at: number | null;
}

// Accounts and passkeys

export async function createAccountWithPasskey(
  db: D1Database,
  passkey: { id: string; publicKey: Uint8Array; counter: number; transports: string[] },
): Promise<string> {
  const account = randomId("acct");
  const now = Date.now();
  await db.batch([
    db.prepare("INSERT INTO accounts (id, created_at) VALUES (?, ?)").bind(account, now),
    db
      .prepare(
        "INSERT INTO passkeys (id, account_id, public_key, counter, transports, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .bind(passkey.id, account, passkey.publicKey, passkey.counter, JSON.stringify(passkey.transports), now),
  ]);
  return account;
}

export async function accountExists(db: D1Database, account: string): Promise<boolean> {
  return (await db.prepare("SELECT 1 FROM accounts WHERE id = ?").bind(account).first()) !== null;
}

export async function findPasskey(db: D1Database, id: string): Promise<PasskeyRow | null> {
  return db
    .prepare("SELECT id, account_id, public_key, counter, transports FROM passkeys WHERE id = ?")
    .bind(id)
    .first<PasskeyRow>();
}

export async function usePasskey(db: D1Database, id: string, counter: number): Promise<void> {
  await db.prepare("UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?").bind(counter, Date.now(), id).run();
}

// Device codes

export async function createDeviceCode(
  db: D1Database,
  code: { deviceCodeHash: string; userCode: string; clientId: string; machineName: string; app: string; expiresAt: number },
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO device_codes (device_code_hash, user_code, client_id, machine_name, app, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)",
    )
    .bind(code.deviceCodeHash, code.userCode, code.clientId, code.machineName, code.app, Date.now(), code.expiresAt)
    .run();
}

export async function deviceCodeByUserCode(db: D1Database, userCode: string): Promise<DeviceCodeRow | null> {
  return db.prepare("SELECT * FROM device_codes WHERE user_code = ?").bind(userCode).first<DeviceCodeRow>();
}

export async function deviceCodeByHash(db: D1Database, hash: string): Promise<DeviceCodeRow | null> {
  return db.prepare("SELECT * FROM device_codes WHERE device_code_hash = ?").bind(hash).first<DeviceCodeRow>();
}

export async function markPolled(db: D1Database, hash: string, now: number): Promise<void> {
  await db.prepare("UPDATE device_codes SET polled_at = ? WHERE device_code_hash = ?").bind(now, hash).run();
}

/** Decide a pending code. Returns false if it was no longer pending. */
export async function decideDeviceCode(
  db: D1Database,
  userCode: string,
  decision: { status: "approved"; account: string } | { status: "denied" },
): Promise<boolean> {
  const result = await db
    .prepare(
      "UPDATE device_codes SET status = ?, account_id = ? WHERE user_code = ? AND status = 'pending' AND expires_at > ?",
    )
    .bind(decision.status, decision.status === "approved" ? decision.account : null, userCode, Date.now())
    .run();
  return result.meta.changes === 1;
}

/** Use an approved code once. Returns false if another poll already used it. */
export async function claimDeviceCode(db: D1Database, hash: string): Promise<boolean> {
  const result = await db
    .prepare("UPDATE device_codes SET status = 'used' WHERE device_code_hash = ? AND status = 'approved'")
    .bind(hash)
    .run();
  return result.meta.changes === 1;
}

// Machines

/** Link a machine to an account. Returns the new machine and the one it replaced, if any. */
export async function linkMachine(
  db: D1Database,
  machine: { account: string; credentialHash: string; name: string; app: string },
): Promise<{ id: string; replaced: string[] }> {
  const id = randomId("mch");
  const now = Date.now();
  const [previous] = await db.batch<{ id: string }>([
    db
      .prepare("UPDATE machines SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL RETURNING id")
      .bind(now, machine.account),
    db
      .prepare(
        "INSERT INTO machines (id, account_id, credential_hash, name, app, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .bind(id, machine.account, machine.credentialHash, machine.name, machine.app, now),
  ]);
  return { id, replaced: (previous?.results ?? []).map((row) => row.id) };
}

export async function machineByCredential(db: D1Database, hash: string): Promise<MachineRow | null> {
  return db
    .prepare("SELECT id, account_id, name, app, created_at FROM machines WHERE credential_hash = ? AND revoked_at IS NULL")
    .bind(hash)
    .first<MachineRow>();
}

export async function linkedMachine(db: D1Database, account: string): Promise<MachineRow | null> {
  return db
    .prepare("SELECT id, account_id, name, app, created_at FROM machines WHERE account_id = ? AND revoked_at IS NULL")
    .bind(account)
    .first<MachineRow>();
}

/** Revoke a machine's credential. Returns false if it was not active. */
export async function revokeMachine(db: D1Database, account: string, id: string): Promise<boolean> {
  const result = await db
    .prepare("UPDATE machines SET revoked_at = ? WHERE id = ? AND account_id = ? AND revoked_at IS NULL")
    .bind(Date.now(), id, account)
    .run();
  return result.meta.changes === 1;
}

// Agents

interface StoredAgent extends Omit<AgentRow, "scopes"> {
  scopes: string;
}

function agentRow(row: StoredAgent): AgentRow {
  return { ...row, scopes: JSON.parse(row.scopes) as Scope[] };
}

const AGENT_COLUMNS =
  "id, account_id, client_id, name, domain, redirect_host, scopes, disclosure, created_at, last_used_at";

/**
 * Record an agent the user just allowed. A client that registered itself gets one
 * connection per account, so connecting it again replaces the previous one.
 */
export async function connectAgent(
  db: D1Database,
  agent: Omit<AgentRow, "id" | "created_at" | "last_used_at">,
  replacePrevious: boolean,
): Promise<string> {
  const id = randomId("agt");
  const now = Date.now();
  const insert = db
    .prepare(
      `INSERT INTO agents (${AGENT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
    )
    .bind(
      id,
      agent.account_id,
      agent.client_id,
      agent.name,
      agent.domain,
      agent.redirect_host,
      JSON.stringify(agent.scopes),
      agent.disclosure,
      now,
    );
  if (replacePrevious) {
    await db.batch([
      db
        .prepare("UPDATE agents SET revoked_at = ? WHERE account_id = ? AND client_id = ? AND revoked_at IS NULL")
        .bind(now, agent.account_id, agent.client_id),
      insert,
    ]);
  } else {
    await insert.run();
  }
  return id;
}

export async function activeAgent(db: D1Database, id: string): Promise<AgentRow | null> {
  const row = await db
    .prepare(`SELECT ${AGENT_COLUMNS} FROM agents WHERE id = ? AND revoked_at IS NULL`)
    .bind(id)
    .first<StoredAgent>();
  return row ? agentRow(row) : null;
}

export async function activeAgents(db: D1Database, account: string): Promise<AgentRow[]> {
  const { results } = await db
    .prepare(`SELECT ${AGENT_COLUMNS} FROM agents WHERE account_id = ? AND revoked_at IS NULL ORDER BY created_at DESC`)
    .bind(account)
    .all<StoredAgent>();
  return results.map(agentRow);
}

/** Revoke an agent of this account. Returns false if it was not active. */
export async function revokeAgent(db: D1Database, account: string, id: string): Promise<boolean> {
  const result = await db
    .prepare("UPDATE agents SET revoked_at = ? WHERE id = ? AND account_id = ? AND revoked_at IS NULL")
    .bind(Date.now(), id, account)
    .run();
  return result.meta.changes === 1;
}

/** Change what precision an agent of this account gets, from its next call. */
export async function setAgentPrecision(
  db: D1Database,
  account: string,
  id: string,
  disclosure: Disclosure,
): Promise<boolean> {
  const agent = await activeAgent(db, id);
  if (agent === null || agent.account_id !== account) return false;
  const scopes: Scope[] = agent.scopes.filter((scope) => scope !== "amounts.read");
  if (disclosure === "amounts") scopes.push("amounts.read");
  const result = await db
    .prepare("UPDATE agents SET disclosure = ?, scopes = ? WHERE id = ? AND account_id = ? AND revoked_at IS NULL")
    .bind(disclosure, JSON.stringify(scopes), id, account)
    .run();
  return result.meta.changes === 1;
}

// Calls

export function recordCall(
  db: D1Database,
  call: { account: string; agent: string; tool: string; outcome: string; ms: number },
): Promise<unknown> {
  const now = Date.now();
  return db.batch([
    db
      .prepare("INSERT INTO calls (account_id, agent_id, tool, outcome, ms, at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(call.account, call.agent, call.tool, call.outcome, Math.round(call.ms), now),
    db.prepare("UPDATE agents SET last_used_at = ? WHERE id = ?").bind(now, call.agent),
  ]);
}

export interface CallRow {
  agent_id: string;
  tool: string;
  outcome: string;
  ms: number;
  at: number;
}

export async function recentCalls(db: D1Database, account: string, limit = 20): Promise<CallRow[]> {
  const { results } = await db
    .prepare("SELECT agent_id, tool, outcome, ms, at FROM calls WHERE account_id = ? ORDER BY at DESC LIMIT ?")
    .bind(account, limit)
    .all<CallRow>();
  return results;
}

// Retention

export const CALL_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export async function sweep(db: D1Database, now = Date.now()): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM calls WHERE at < ?").bind(now - CALL_RETENTION_MS),
    db.prepare("DELETE FROM device_codes WHERE expires_at < ?").bind(now - 24 * 60 * 60 * 1000),
  ]);
}

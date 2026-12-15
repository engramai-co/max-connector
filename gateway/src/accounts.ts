/** Accounts, passkeys, linked machines, device codes, connected agents and call records in D1. */
import { effectiveDisclosure, validScopes, type Disclosure, type Scope } from "./contract";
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
  replaces_machine_id: string | null;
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

export async function usePasskey(db: D1Database, id: string, counter: number): Promise<boolean> {
  const result = await db
    .prepare("UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ? AND (counter = 0 OR counter < ?)")
    .bind(counter, Date.now(), id, counter)
    .run();
  return result.meta.changes === 1;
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
  decision: { status: "approved"; account: string; replace: string | null } | { status: "denied" },
): Promise<boolean> {
  const approval = decision.status === "approved" ? decision : null;
  const result = await db
    .prepare(
      `UPDATE device_codes SET status = ?, account_id = ?, replaces_machine_id = ?
       WHERE user_code = ? AND status = 'pending' AND expires_at > ?`,
    )
    .bind(decision.status, approval?.account ?? null, approval?.replace ?? null, userCode, Date.now())
    .run();
  return result.meta.changes === 1;
}

export async function linkMachine(
  db: D1Database,
  code: DeviceCodeRow,
  credentialHash: string,
): Promise<string | null> {
  const id = randomId("mch");
  const now = Date.now();
  const [created] = await db.batch([
    db
      .prepare(
        `INSERT INTO machines (id, account_id, credential_hash, name, app, created_at)
         SELECT ?, d.account_id, ?, d.machine_name, d.app, ? FROM device_codes d
         WHERE d.device_code_hash = ? AND d.status = 'approved' AND d.expires_at > ?
           AND d.replaces_machine_id IS (SELECT id FROM machines WHERE account_id = d.account_id AND revoked_at IS NULL)`,
      )
      .bind(id, credentialHash, now, code.device_code_hash, now),
    db
      .prepare(
        `UPDATE machines SET revoked_at = ? WHERE id = ? AND account_id = ? AND revoked_at IS NULL
         AND EXISTS (SELECT 1 FROM machines WHERE id = ?)`,
      )
      .bind(now, code.replaces_machine_id, code.account_id, id),
    db
      .prepare(
        `UPDATE agents SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL
         AND EXISTS (SELECT 1 FROM machines WHERE id = ?)
         AND EXISTS (SELECT 1 FROM machines WHERE account_id = agents.account_id AND id <> ?)`,
      )
      .bind(now, code.account_id, id, id),
    db
      .prepare(
        `UPDATE device_codes SET status = CASE WHEN EXISTS (SELECT 1 FROM machines WHERE id = ?) THEN 'used' ELSE 'denied' END
         WHERE device_code_hash = ? AND status = 'approved'`,
      )
      .bind(id, code.device_code_hash),
  ]);
  return created?.meta.changes === 1 ? id : null;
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

function permissions(row: Pick<StoredAgent, "scopes" | "disclosure">) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.scopes);
  } catch {
    parsed = null;
  }
  const scopes = validScopes(parsed) ? parsed : [];
  return { scopes, disclosure: effectiveDisclosure({ disclosure: row.disclosure, scopes }) };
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
  machine: string | null,
  replacePrevious: boolean,
): Promise<string | null> {
  const id = randomId("agt");
  const now = Date.now();
  const insert = db
    .prepare(
      `INSERT INTO agents (${AGENT_COLUMNS}) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL
       WHERE ? IS (SELECT id FROM machines WHERE account_id = ? AND revoked_at IS NULL)`,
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
      machine,
      agent.account_id,
    );
  const revokePrevious = db
    .prepare(
      `UPDATE agents SET revoked_at = ? WHERE account_id = ? AND client_id = ? AND revoked_at IS NULL
       AND id <> ? AND EXISTS (SELECT 1 FROM agents WHERE id = ?)`,
    )
    .bind(now, agent.account_id, agent.client_id, id, id);
  const [created] = await db.batch(replacePrevious ? [insert, revokePrevious] : [insert]);
  return created?.meta.changes === 1 ? id : null;
}

export async function activeAgent(db: D1Database, id: string) {
  const row = await db
    .prepare(
      `SELECT ${AGENT_COLUMNS},
       (SELECT id FROM machines WHERE account_id = agents.account_id AND revoked_at IS NULL) AS machine
       FROM agents WHERE id = ? AND revoked_at IS NULL`,
    )
    .bind(id)
    .first<StoredAgent & { machine: string | null }>();
  return row ? { ...row, ...permissions(row) } : null;
}

export async function activeAgents(db: D1Database, account: string): Promise<AgentRow[]> {
  const { results } = await db
    .prepare(`SELECT ${AGENT_COLUMNS} FROM agents WHERE account_id = ? AND revoked_at IS NULL ORDER BY created_at DESC`)
    .bind(account)
    .all<StoredAgent>();
  return results.map((row) => ({ ...row, ...permissions(row) }));
}

export async function machineAgents(db: D1Database, credentialHash: string) {
  const { results } = await db
    .prepare(
      `SELECT CASE WHEN a.name = a.client_id THEN 'Agent' ELSE a.name END AS name, a.scopes, a.disclosure
       FROM machines m LEFT JOIN agents a ON a.account_id = m.account_id AND a.revoked_at IS NULL
       WHERE m.credential_hash = ? AND m.revoked_at IS NULL ORDER BY a.created_at DESC`,
    )
    .bind(credentialHash)
    .all<Pick<StoredAgent, "name" | "scopes" | "disclosure"> | { name: null }>();
  if (results.length === 0) return null;
  return results.flatMap((row) => row.name === null ? [] : [{ name: row.name, disclosure: permissions(row).disclosure }]);
}

/** Revoke an agent of this account. Returns false if it was not active. */
export async function revokeAgent(db: D1Database, account: string, id: string): Promise<boolean> {
  const result = await db
    .prepare("UPDATE agents SET revoked_at = ? WHERE id = ? AND account_id = ? AND revoked_at IS NULL")
    .bind(Date.now(), id, account)
    .run();
  return result.meta.changes === 1;
}

export async function limitToRatios(db: D1Database, account: string, id: string): Promise<void> {
  await db
    .prepare(
      `UPDATE agents SET disclosure = 'ratios',
       scopes = (SELECT json_group_array(value) FROM json_each(agents.scopes) WHERE value <> 'amounts.read')
       WHERE id = ? AND account_id = ? AND revoked_at IS NULL AND disclosure = 'amounts'`,
    )
    .bind(id, account)
    .run();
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
    db.prepare("DELETE FROM used_passkey_challenges WHERE expires_at <= ?").bind(now),
  ]);
}

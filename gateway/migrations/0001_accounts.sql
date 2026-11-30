-- Accounts sign in with passkeys, link one Trading Max machine each and connect agents.
-- OAuth clients, grants and tokens live in OAUTH_KV, managed by the Workers OAuth provider.
-- Nothing here holds portfolio data, tool arguments or fact packs.

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

CREATE TABLE passkeys (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  public_key BLOB NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  transports TEXT,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX passkeys_account ON passkeys(account_id);

-- One active machine per account: linking another revokes the previous credential.
CREATE TABLE machines (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  credential_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  app TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX machines_account ON machines(account_id);

-- OAuth device authorization (RFC 8628). Only a hash of the device code is kept.
CREATE TABLE device_codes (
  device_code_hash TEXT PRIMARY KEY,
  user_code TEXT NOT NULL UNIQUE,
  client_id TEXT NOT NULL,
  machine_name TEXT NOT NULL,
  app TEXT NOT NULL,
  account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'denied', 'used')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  polled_at INTEGER
);
CREATE INDEX device_codes_expires ON device_codes(expires_at);

-- One row per agent the user connected. The row, not the token, decides what the agent
-- may read, so a change or a revocation applies from the next call.
CREATE TABLE agents (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  name TEXT NOT NULL,
  domain TEXT,
  redirect_host TEXT NOT NULL,
  scopes TEXT NOT NULL,
  disclosure TEXT NOT NULL CHECK (disclosure IN ('ratios', 'amounts')),
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX agents_account ON agents(account_id);

-- Call metadata only: never arguments or pack content. Kept for 30 days.
CREATE TABLE calls (
  account_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  outcome TEXT NOT NULL,
  ms INTEGER NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX calls_agent_at ON calls(agent_id, at);
CREATE INDEX calls_at ON calls(at);

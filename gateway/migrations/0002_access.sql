CREATE TABLE used_passkey_challenges (
  challenge_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);

ALTER TABLE device_codes ADD COLUMN replaces_machine_id TEXT;

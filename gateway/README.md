# Max Connect gateway

The Cloudflare Worker that agents and browsers reach at
`connect.tradingmax.engramai.co`. It signs people in with passkeys, links
Trading Max with device authorization, authorizes agents with OAuth 2.1, serves
MCP over streamable HTTP and holds one hub per account for the WebSocket that
Trading Max opens. It checks every pack against the exported contract. See the
[charter](../CHARTER.md#6-architecture).

```bash
npm ci
npm run typecheck
npm test            # Vitest inside the Workers runtime
```

To run it locally, copy `.dev.vars.example` to `.dev.vars`, then:

```bash
npx wrangler d1 migrations apply max-connect --local
npm run dev
```

| Path | Purpose |
| --- | --- |
| `/` | Passkey sign-in; then the linked Trading Max, connected agents and recent calls |
| `/mcp` | MCP for agents the user connected. `/authorize`, `/token`, `/register` and `/.well-known/` serve OAuth |
| `/device`, `/device/code`, `/device/token` | Device authorization: Trading Max asks for a code and the user confirms it |
| `/link` | The WebSocket Trading Max opens with its machine credential |
| `GET /machine/agents` | The linked machine's bearer returns only active agents' names and disclosure levels |
| `/machine/unlink` | Trading Max revokes its own credential |
| `/e/<fact-id>` | The matching fact or lead for the signed-in owner, at ratio precision |
| `/demo/mcp`, `/demo/e/<fact-id>` | The public demo on synthetic data, without sign-in |

## Access and privacy

An agent that omits `scope` starts with `portfolio.read` and ratios. Explicit
requests limit what the user can approve. Drafting and amounts each require
opt-in. Issuance, refresh and every MCP request intersect token scopes with
the active D1 grant. Reducing precision takes effect immediately. Sharing
amounts again requires fresh consent.

Passkeys require user verification. Migration `0002_access.sql` records hashes
of consumed challenges until the daily cleanup and binds replacement approval
to the machine shown. Relinking, including after unlinking, disconnects prior
agents. Migration `0003_draft_consent.sql` removes the old preselected draft
permission. Reconnect to opt in. Apply both migrations before using this version.

D1 keeps accounts, passkey public keys, device authorizations, machine credential
hashes, connected agents and 30 days of call metadata. KV keeps OAuth clients
and grants with hashed tokens. The gateway stores no fact packs. Worker logs,
invocation logs and traces are disabled, and query string redaction is enabled.

## Deploy

The gateway runs as the Worker `max-connect` on
`connect.tradingmax.engramai.co`, in the Cloudflare account that holds the
engramai.co zone. Wrangler's login for that account is kept apart from the
default one:

```bash
export XDG_CONFIG_HOME="$HOME/.local/state/max-connector/cloudflare"
export CLOUDFLARE_ACCOUNT_ID=<the account that holds engramai.co>
npx wrangler d1 migrations apply max-connect --remote
npx wrangler deploy
```

Set secrets with `npx wrangler secret put <NAME>`: `SESSION_SECRET`, a random
value of at least 32 bytes that signs session cookies, and `MACHINE_TOKENS`,
which maps the digest of the demo machine's token to the `demo` account.
`DEV_AGENT_TOKENS` is for tests and local development only. Roll back with
`npx wrangler rollback`.

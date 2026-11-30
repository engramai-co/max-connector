# Max Connect gateway

The Cloudflare Worker that agents call. It serves MCP over streamable HTTP, holds
one hub per account for the WebSocket that Trading Max opens, checks every pack
against the exported contract and serves the evidence pages. See the
[charter](../CHARTER.md#6-architecture).

```bash
npm ci
npm run typecheck
npm test            # Vitest inside the Workers runtime
npm run dev         # wrangler dev; copy .dev.vars.example to .dev.vars first
```

| Path | Purpose |
| --- | --- |
| `/mcp` | MCP for signed-in agents. Until OAuth (#10) it accepts development tokens. |
| `/demo/mcp` | MCP for the public demo, answered by the synthetic machine |
| `/demo/e/<fact-id>` | The fact behind a demo link |
| `/link` | The WebSocket Trading Max opens. Until device authorization (#22) it accepts machine tokens. |

Tokens are configured only as SHA-256 digests. Nothing here stores fact packs or
logs their content.

## Deploy

The gateway runs as the Worker `max-connect` on
`connect.tradingmax.engramai.co`, in the Cloudflare account that holds the
engramai.co zone. Wrangler's login for that account is kept apart from the
default one:

```bash
export XDG_CONFIG_HOME="$HOME/.local/state/max-connector/cloudflare"
export CLOUDFLARE_ACCOUNT_ID=<the account that holds engramai.co>
npx wrangler deploy
```

Set secrets with `npx wrangler secret put <NAME>`: `MACHINE_TOKENS` maps the
digest of the demo machine's token to the `demo` account. Roll back with
`npx wrangler rollback`.

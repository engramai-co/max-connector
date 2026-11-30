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

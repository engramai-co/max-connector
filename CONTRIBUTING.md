# Contributing

Max Connector is an Engram-led open-source project. Read the [charter](CHARTER.md)
first: it explains what the connector promises and the decisions that bound it.

Open an issue before a material change to the contract, the link, the gateway's
security or what is disclosed to agents. Documentation, tests and small fixes may
go straight to a pull request.

## Setup

You need Python 3.12 with [uv](https://docs.astral.sh/uv/) and Node.js 24.

```bash
git clone https://github.com/engramai-co/max-connector.git
cd max-connector
(cd python && uv sync --frozen)
(cd gateway && npm ci)
```

## Layout

| Path | Contents |
| --- | --- |
| `python/` | The contract models, the machine link client, the runtime and the synthetic source |
| `contract/` | JSON generated from the models for the gateway; never edited by hand |
| `gateway/` | The Cloudflare Worker: MCP endpoint, account hubs and pages |
| `scripts/e2e.sh` | The whole chain on one machine: MCP client → gateway → synthetic machine |

## Before submitting a change

Run the checks in [AGENTS.md](AGENTS.md#checks). Keep fixtures synthetic, keep the
contract export current, and describe in the pull request what the change means
for users and for agents.

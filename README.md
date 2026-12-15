# Max Connector

### Your portfolio and your reasons, in any agent.

Max Connector lets an authorised MCP client ask about your
[Trading Max](https://github.com/engramai-co/trading-max) portfolio. Every
figure it returns carries its source and as-of time. It cannot trade, and
it never tells anyone to buy or sell.

> **Status: M0 and M1 in progress.** The gateway runs at
> `connect.tradingmax.engramai.co` with passkey sign-in, device linking and
> OAuth for agents. The [Trading Max integration](https://github.com/engramai-co/max-connector/issues/8)
> requires a build that includes **Settings → Connected AI**. Investment memory
> and individual client compatibility checks are still in progress. The
> [charter](CHARTER.md) explains the design, and the
> [milestones](https://github.com/engramai-co/max-connector/milestones) track
> the work. To develop, see [CONTRIBUTING.md](CONTRIBUTING.md).

## What it promises

- **Sourced numbers.** Agents receive fact packs, not raw records. Each fact has
  an ID, a value with its unit, an as-of time and a link to the data behind it.
  Missing or stale data is stated, never filled in.
- **One memory across agents.** The reason you give Grok for a purchase is the
  thesis Claude checks next quarter. Theses are plain Markdown files that you
  own. Agents can only draft them.
- **You decide what is shared.** Each agent has its own access, which you can
  revoke at any time. By default agents see weights, returns and other
  percentages, not amounts, quantities or account identifiers. Every call is
  recorded.

## How it works

```text
Grok · Muse · ChatGPT · Claude · Codex          your browser, any device
              │                                       │
              ▼                                       ▼
Max Connect · connect.tradingmax.engramai.co
  sign-in · agent access · evidence · drafts to approve
              ▲
              │ one connection, opened by Trading Max
              │
Trading Max on your Mac
  Trading 212 data · fact packs · filtering · your theses
```

1. On the computer running a confirmed local Trading Max workspace, choose
   **Settings → Connected AI → Connect**. Check the code and use a passkey
   to approve the connection.
2. Add `https://connect.tradingmax.engramai.co/mcp` to a client supporting
   Streamable HTTP and OAuth with PKCE. Choose `portfolio.read` for read-only
   portfolio access. Ask for your three largest direct holdings by weight and
   follow a source link to check the figures.

Trading Max keeps one outbound connection and filters figures locally.
Max Connect passes fact packs to your agent and keeps none of them. The
agent provider's terms apply to what it receives. Pause sharing in Trading
Max or revoke one agent at [Max Connect](https://connect.tradingmax.engramai.co/).

## Example

Figures are synthetic.

```text
You    Why is my portfolio down today?
Agent  As of 21:00 it is down 1.8% today, mostly from NVDA (−0.6 pp) and AMD
       (−0.4 pp) [ev_7c1d].

You    I'm thinking of adding to AMD.
Agent  AMD is 6.2% of invested assets directly and 8.9% including funds
       [ev_31b0]. Your thesis says you would reconsider after two consecutive
       quarters of falling gross margin; the latest quarter was the first
       [ev_c4e8]. Your last five purchases before earnings trailed the S&P 500
       by 3.1 percentage points on average over the next 20 sessions [ev_9a62].
```

The agent reports facts and the criteria you wrote down. The decision stays
yours.

## What it will never do

- Place, change or cancel orders, or hold broker credentials.
- Recommend buying or selling a security.
- Turn a draft into an active thesis or decision note without your approval.
- Keep your portfolio figures on Engram's servers.

## Roadmap

| Milestone | Outcome |
| --- | --- |
| M0 · Contract and gateway | Fact-pack and link contracts, the gateway and a public demo on synthetic data |
| M1 · Connect your Trading Max | One-step linking, passkey sign-in, per-agent access, evidence and connected-agent pages |
| M2 · Investment memory | Markdown theses, drafts approved on the website, thesis checks and pre-trade checks |
| M3 · Trading Max users | Setup for every Trading Max user and listings in agent directories |

The [charter](CHARTER.md) explains the reasoning, the agent contract, the
memory model, the architecture and the security model.

## Relationship to Trading Max

Trading Max collects the data and calculates every figure. Max Connector is how
agents reach it. The first users are the Engram team, then existing Trading Max
users.

## License

Max Connector is open source under the [Apache License 2.0](LICENSE).
“Trading Max”, “Engram” and their marks are project brand assets; see the
[trademark notice](https://github.com/engramai-co/trading-max/blob/main/TRADEMARKS.md).
It is an independent project, not affiliated with or endorsed by Trading 212,
xAI, Meta, OpenAI or Anthropic, and nothing here is investment advice.

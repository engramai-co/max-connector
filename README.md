# Max Connector

### Your portfolio and your reasons, in any agent.

Max Connector lets AI agents such as Grok, Muse, ChatGPT, Claude and Codex read
your [Trading Max](https://github.com/engramai-co/trading-max) portfolio and
your own investment theses. Every figure it returns carries its source and
as-of time. It cannot trade, and it never tells anyone to buy or sell.

> **Status: design.** There is nothing to install yet. This repository holds
> the [charter](CHARTER.md), the draft agent contract and the first
> [milestones](https://github.com/engramai-co/max-connector/milestones).

## What it promises

- **Sourced numbers.** Agents receive fact packs, not raw records. Each fact has
  an ID, a value with its unit, an as-of time and a link to the original chart
  or record. Missing or stale data is stated, never filled in.
- **One memory across agents.** The reason you give Grok for a purchase is the
  thesis Claude checks next quarter. Theses are plain Markdown files that you
  own. Agents can only draft them.
- **You decide what is shared.** Each agent has its own access, which you can
  revoke at any time. By default agents see weights, returns and other
  percentages, not amounts, quantities or account identifiers. Every read is
  logged.

## How it works

```text
Grok · Muse · ChatGPT · Claude · Codex
              │  MCP or OpenAPI, authorized per agent
              ▼
Max Connector              public HTTPS, through your own tunnel
  fact packs · disclosure filter · memory drafts · verify · audit log
              │  read-only, on the same machine
              ▼
Trading Max service        private: your machine or private network
  Trading 212 data · snapshots · evidence pages · approval inbox
```

You run the connector beside your own always-on Trading Max service, for
example on a Mac mini. Only the connector is reachable from the internet.
Trading Max, its credentials and its full data stay private. Whatever an agent
reads is sent to that agent's provider and handled under its terms.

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
- Send your data to a service run by Engram. The only Engram-hosted part is a
  public demo that serves synthetic data.

## Roadmap

| Milestone | Outcome |
| --- | --- |
| M0 · Contract and demo | Fact-pack contract, ten agent tools and a public demo on synthetic data |
| M1 · Self-hosted read path | Your real portfolio, ratios by default, per-agent access, audit log, evidence links |
| M2 · Investment memory | Markdown theses, drafts with approval, thesis checks and pre-trade checks |
| M3 · Trading Max users | Setup from Trading Max and listings in agent marketplaces |

The [charter](CHARTER.md) explains the reasoning, the agent contract, the
memory model and the security model.

## Relationship to Trading Max

Trading Max collects the data and calculates every figure. You still look at
charts and approve memory there. Max Connector is how agents reach it. The
first users are the Engram team, then existing Trading Max users who run their
own service.

## License

Max Connector is open source under the [Apache License 2.0](LICENSE).
“Trading Max”, “Engram” and their marks are project brand assets; see the
[trademark notice](https://github.com/engramai-co/trading-max/blob/main/TRADEMARKS.md).
It is an independent project, not affiliated with or endorsed by Trading 212,
xAI, Meta, OpenAI or Anthropic, and nothing here is investment advice.

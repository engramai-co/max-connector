# Threat model

The gateway at `connect.tradingmax.engramai.co` is the first part of Max Connector
that faces the internet, and it carries user data in transit. This document lists
what could go wrong, what prevents it and which test checks the control. Update it
in any pull request that changes authentication, disclosure, the link or what the
gateway keeps. See [charter §7](../CHARTER.md#7-security-and-privacy).

## What is protected

| Asset | Where it lives |
| --- | --- |
| Portfolio figures and theses | Trading Max, on the user's machine. Fact packs cross the gateway in transit only. |
| Money, quantities and average prices | Leave the machine only for an agent the user chose to give amounts |
| The user's account | D1: account ID, passkey public keys; a signed session cookie in the browser |
| The machine credential (`mc_…`) | The machine's credential store; D1 keeps only its SHA-256 |
| Agent access | KV: OAuth grants and tokens, stored as hashes by the Workers OAuth provider; D1: one record per agent with its scopes and precision |
| Call history | D1: time, agent, tool, outcome and latency; deleted after 30 days |

## Boundaries

```text
agent ──(OAuth access token)──▶ gateway ──(WebSocket opened by the machine)──▶ Trading Max
browser ──(passkey, session cookie)──▶ gateway
```

The machine opens the only connection to it, holds no inbound port and decides
what leaves. The gateway decides who may ask. Neither can place an order: nothing
in the contract writes to a broker.

## Threats and controls

| # | Threat | Controls | Tests | Open |
| --- | --- | --- | --- | --- |
| 1 | **Prompt injection in the calling agent** makes it read or draft more than the user asked | Per-agent scopes chosen at consent; ratios by default; agents can only draft notes that the user approves; 60 calls a minute per agent; every call listed on the account page; disconnect in one action | `gateway.test.ts`: *refuses a tool outside the agent's scopes without asking the machine*; `accounts.test.ts`: *connects an agent with the access the user chose, then disconnects it*; `test_runtime.py`: `test_scope_is_checked_before_the_source` | Injection evals (#7) |
| 2 | **Instructions hidden in third-party text** (headlines, notes) | Leads are marked `untrusted`; every pack and the MCP instructions say that text inside facts and leads is data; statements are written by Trading Max from numbers, never copied from third parties | `gateway.test.ts`: *initialises with instructions that forbid advice*; `test_contract.py` | Injection evals (#7) |
| 3 | **An agent publishes what it reads**, for example in a public reply | Ratios unless the user gives one agent amounts; the consent page names the recipient; precision can be lowered per agent at any time | `test_disclosure.py` (all tools, any arguments); `gateway.test.ts`: *withholds a pack that would leak amounts*; `accounts.test.ts`: *changes an agent's precision from its next call* | Which platforms call connectors from public surfaces (#6) |
| 4 | **A leaked agent token** | Access tokens last an hour and refresh tokens rotate; the agent's D1 record is checked on every call, so disconnecting stops the next call; scopes and rate limits bound what a token can do | `accounts.test.ts`: *connects an agent … then disconnects it* (401 on the next call) | — |
| 5 | **A leaked machine credential** lets someone pose as the user's machine: answer their agents with false facts and receive their calls, including draft text. It does not reveal the real portfolio. | Shown once and stored as a hash; one machine per account; linking again revokes it and closes its link with 4003; unlink from Trading Max or the website | `accounts.test.ts`: *revokes the previous machine when another one links*, *unlinks from Trading Max and from the website* | Rotation (#22) |
| 6 | **Device-code phishing or guessing.** An attacker gets a user to approve the attacker's code, linking a hostile machine; or guesses a pending code and approves it from their own account, so the victim's Trading Max answers the attacker's agents | Codes are 8 letters from 20 consonants, valid for 10 minutes and used once; lookups and approvals are limited per address; the page shows the code and machine name to compare with Trading Max and warns before replacing a linked machine | `accounts.test.ts`: *links Trading Max once the signed-in user confirms the code*, *asks a client that polls too fast to slow down*, *reports a denied code and rejects unknown clients* | Trading Max should show which account it linked to (#8) |
| 7 | **A call routed to the wrong account** | Hubs are Durable Objects named by account; the Worker sets the account from the verified credential and drops any account header a client sent; an agent's account comes from its grant and must match its D1 record; the machine learns its account in `welcome` | `gateway.test.ts`: *routes a call to the machine and returns its pack*; `accounts.test.ts` (each test uses its own account) | The machine does not yet check `welcome.account` against the account it linked to (#8) |
| 8 | **Cross-site requests and clickjacking** on the website | `__Host-` cookies that are HttpOnly, Secure and SameSite=Lax; an Origin check on every POST; consent handles bound to the browser and used once; `frame-ancestors 'none'`; scripts only from the gateway itself | `accounts.test.ts`: *rejects a passkey it does not know and requests from other sites*, *rejects consent posted from another site* | — |
| 9 | **Script injection** through a name an agent registered | Everything an agent supplies is escaped; the Content Security Policy forbids inline scripts | `accounts.test.ts`: *escapes the name an agent registered with* | — |
| 10 | **An agent pretends to be another**, for example a self-registered client named "ChatGPT" | The consent page says when a name is unverified, shows the verified domain of a client metadata document and where tokens go, and warns when they go to this computer | `accounts.test.ts`: consent page content | — |
| 11 | **A compromised gateway** | It keeps no packs and logs no arguments or content; its code is open. The machine answers only contract tools, filters before sending and cannot reach a broker; drafts change nothing until approved | `test_disclosure.py`; `test_machine.py` | A gateway could send a grant with amounts, read packs in transit and forge approvals: Trading Max should cap precision locally (#8), and approvals could be signed with the user's passkey (charter open question 7) |
| 12 | **Denial of service** against the gateway or the machine | Cloudflare's edge protections; per-agent and per-address rate limits; at most 16 calls in flight per account; deadlines of at most 30 seconds; 1 MiB messages; the machine answers four calls at a time | `gateway.test.ts`: *reports a silent machine as past its deadline*; `test_runtime.py`: `test_deadline_and_failures_are_contained` | — |
| 13 | **A stolen session cookie** | HttpOnly and host-only; expires after 30 days; signed with `SESSION_SECRET`; useless once the account is gone | `accounts.test.ts`: *creates an account, signs out and signs in again* | Sessions cannot be revoked one by one; rotating `SESSION_SECRET` signs everyone out |
| 14 | **A lost passkey** locks the user out | Passkeys sync through the user's password manager | — | Recovery through a one-time link from Trading Max (#10) |
| 15 | **A compromised dependency or workflow** | Lockfiles; install scripts allowed only for esbuild and workerd; Actions pinned by commit; secret scanning and CodeQL on every pull request | CI | — |

## Review

Reviews of #8, #9, #10, #13, #21 and #22 refer to the rows above. Changes that
add a credential, a hop or a stored field add a row here first.

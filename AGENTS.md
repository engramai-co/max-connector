# Max Connector agent instructions

Read the [charter](CHARTER.md) before changing behaviour. It records the
decisions that bound this repository; change one only in a pull request that
also updates the charter's decision log.

## Design principles

Aim for the finish of the Linear website or Apple Notes: a single clear purpose,
a simple architecture, restrained design and a refined implementation. Every
decision must improve the user experience (UX), the developer experience (DX)
and the agent experience (AX) together.

Keep the path short. Every call goes agent → gateway → Trading Max. Do not add a
hop, a process, a port or a credential without a charter decision.

## Rules that protect users

- Nothing places, changes or cancels orders, and nothing recommends buying or
  selling a security.
- Under `ratios`, no money, quantity or account identifier leaves the machine.
  The machine filters and the gateway checks the exported schema; keep both.
- Agents write only memory drafts, and only the signed-in owner approves them.
- The gateway keeps no fact packs and logs neither arguments nor pack content.
- Trading Max calculates every portfolio figure. Do not reimplement its maths here.
- Fixtures are synthetic. Keep synthetic credentials low-entropy, such as
  `machine-demo`, so the secret scan stays quiet.
- Failures use the codes in `contract/errors.json`; never pass upstream error
  text to an agent.

## Contract changes

The Pydantic models in `python/src/max_connector/contract` are the only source.
After changing them, run `uv run max-connector export` in `python/` and commit
the regenerated `contract/` files in the same change.

## Checks

```bash
(cd python && uv sync --frozen && uv run ruff format --check . && uv run ruff check . \
  && uv run max-connector export --check && uv run pytest)
(cd gateway && npm ci && npm run typecheck && npm test)
scripts/e2e.sh
```

The Python link tests and `scripts/e2e.sh` open sockets on 127.0.0.1.

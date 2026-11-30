# max-connector (Python)

The contract, the machine side of the link and the runtime that Trading Max
embeds. See the repository [README](../README.md) and [charter](../CHARTER.md).

```bash
uv sync --frozen
uv run pytest
uv run ruff check && uv run ruff format --check
uv run max-connector export --check
```

`max-connector export` writes the JSON Schemas, the MCP tool list and the error
catalogue in `../contract` from the Pydantic models here. Never edit those files
by hand.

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

## Link a synthetic machine to your account

```bash
uv run max-connector link
uv run max-connector synthetic-machine --credential-file ~/.config/max-connector/machine-credential
uv run max-connector unlink
```

`link` shows a code and opens the page where you confirm it, signed in to Max
Connect. It saves the machine credential in a file only you can read, in
`~/.config/max-connector/` or `$XDG_CONFIG_HOME/max-connector/`, and prints the
path, never the credential. An account links one machine at a time, so this
replaces any machine already linked, such as Trading Max. Your agents then read
the synthetic portfolio. `unlink` revokes the credential and deletes the file.

Add `--no-browser` to only print the address. All three commands take
`--gateway`, such as `http://127.0.0.1:8787` for a local gateway.

## Releases

Tag `python-vX.Y.Z` on main, matching the version in `pyproject.toml`. The
Release workflow runs the checks, builds the package and attaches the wheel, the
source archive and `SHA256SUMS` to a GitHub release. Trading Max installs the
wheel by URL and pins its hash, because its desktop build accepts only hashed,
pre-built packages.

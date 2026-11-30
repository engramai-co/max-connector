"""`max-connector`: export the contract, or link a synthetic portfolio to a gateway."""

from __future__ import annotations

import argparse
import asyncio
import logging
import os
import sys
from pathlib import Path

from . import __version__
from .export import export
from .machine import LinkStatus, MachineLink
from .sources.synthetic import SyntheticSource


def _default_contract_dir() -> Path:
    return Path(__file__).resolve().parents[3] / "contract"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="max-connector")
    commands = parser.add_subparsers(dest="command", required=True)

    export_command = commands.add_parser("export", help="Write the contract files for the gateway.")
    export_command.add_argument("--out", type=Path, default=None)
    export_command.add_argument(
        "--check", action="store_true", help="Fail instead of writing if any file is out of date."
    )

    machine = commands.add_parser(
        "synthetic-machine",
        help="Link the synthetic portfolio to a gateway, for the demo and tests.",
    )
    machine.add_argument("--url", required=True, help="Gateway link address, such as wss://…/link.")
    machine.add_argument(
        "--token-env",
        default="MAX_CONNECTOR_TOKEN",
        help="Environment variable that holds the machine credential.",
    )
    machine.add_argument("--demo-base", default="https://connect.tradingmax.engramai.co/demo")

    args = parser.parse_args(argv)
    if args.command == "export":
        out = args.out or _default_contract_dir()
        stale = export(out, check=args.check)
        if args.check and stale:
            print(f"Out of date in {out}: {', '.join(stale)}. Run max-connector export.")
            return 1
        if not args.check:
            print(f"Wrote {out}" + (f" ({', '.join(stale)} changed)" if stale else " (no changes)"))
        return 0

    token = os.environ.get(args.token_env)
    if not token:
        print(f"Set {args.token_env} to the machine credential.", file=sys.stderr)
        return 2
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    def report(status: LinkStatus) -> None:
        detail = f" in {status.retry_in:.1f}s" if status.retry_in is not None else ""
        logging.info("link %s%s", status.state.value, detail)

    link = MachineLink(
        args.url,
        lambda: token,
        SyntheticSource(base_url=args.demo_base),
        f"max-connector-synthetic/{__version__}",
        on_status=report,
    )
    state = asyncio.run(link.run())
    return 0 if state.value == "stopped" else 1


if __name__ == "__main__":
    raise SystemExit(main())

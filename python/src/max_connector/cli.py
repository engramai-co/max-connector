"""`max-connector`: export the contract, link this machine to an account, or run the
synthetic portfolio on a gateway."""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import logging
import os
import socket
import sys
import webbrowser
from pathlib import Path

from . import __version__
from .credentials import (
    default_credential_path,
    load_credential,
    prepare_credential_file,
    save_credential,
)
from .device import (
    DEFAULT_GATEWAY,
    USER_AGENT,
    DeviceFlowError,
    MachineCredential,
    gateway_origin,
    link_url,
    poll_for_credential,
    request_code,
    unlink,
)
from .export import export
from .machine import LinkStatus, MachineLink
from .sources.synthetic import SyntheticSource

NAME_LIMIT = 64


def _default_contract_dir() -> Path:
    return Path(__file__).resolve().parents[3] / "contract"


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        return args.run(args)
    except KeyboardInterrupt:
        return 130


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="max-connector")
    commands = parser.add_subparsers(dest="command", required=True)

    export_command = commands.add_parser("export", help="Write the contract files for the gateway.")
    export_command.add_argument("--out", type=Path, default=None)
    export_command.add_argument(
        "--check", action="store_true", help="Fail instead of writing if any file is out of date."
    )
    export_command.set_defaults(run=_export)

    link = commands.add_parser("link", help="Link this machine to your Max Connect account.")
    _gateway_option(link)
    link.add_argument(
        "--name", type=_name, help="Shown in your account. Defaults to the host name."
    )
    _credential_option(link)
    link.add_argument("--no-browser", action="store_true", help="Only print the address to open.")
    link.set_defaults(run=_link)

    unlink_command = commands.add_parser(
        "unlink", help="Revoke this machine's credential and delete it."
    )
    _gateway_option(unlink_command)
    _credential_option(unlink_command)
    unlink_command.set_defaults(run=_unlink)

    machine = commands.add_parser(
        "synthetic-machine",
        help="Link the synthetic portfolio to a gateway, for the demo and tests.",
    )
    _gateway_option(machine)
    machine.add_argument("--url", help="Gateway link address. Defaults to the gateway's /link.")
    machine.add_argument(
        "--credential-file",
        type=_path,
        metavar="PATH",
        help="Read the machine credential from this file instead.",
    )
    machine.add_argument(
        "--token-env",
        default="MAX_CONNECTOR_TOKEN",
        help="Environment variable that holds the machine credential.",
    )
    machine.add_argument(
        "--demo-base",
        help=(
            "Where evidence links point. Defaults to the gateway's own pages when linked to an "
            "account with --credential-file, otherwise to its /demo pages."
        ),
    )
    machine.set_defaults(run=_synthetic_machine)
    return parser


def _export(args: argparse.Namespace) -> int:
    out = args.out or _default_contract_dir()
    stale = export(out, check=args.check)
    if args.check and stale:
        print(f"Out of date in {out}: {', '.join(stale)}. Run max-connector export.")
        return 1
    if not args.check:
        print(f"Wrote {out}" + (f" ({', '.join(stale)} changed)" if stale else " (no changes)"))
    return 0


def _link(args: argparse.Namespace) -> int:
    path: Path = args.credential_file or default_credential_path()
    try:
        prepare_credential_file(path)
        credential = asyncio.run(_confirm(args))
    except (DeviceFlowError, OSError) as exc:
        print(exc, file=sys.stderr)
        return 1
    try:
        save_credential(credential, path)
    except OSError as exc:
        print(
            f"Linked {credential.machine_id} but could not save its credential: {exc}",
            file=sys.stderr,
        )
        return 1
    print(f"Linked {credential.machine_id}. Credential saved to {path}")
    return 0


async def _confirm(args: argparse.Namespace) -> MachineCredential:
    gateway = args.gateway or DEFAULT_GATEWAY
    code = await request_code(gateway, name=args.name or _host_name(), app=USER_AGENT)
    print(f"Confirm code {code.user_code} at {code.verification_uri_complete}", flush=True)
    if not args.no_browser:
        with contextlib.suppress(webbrowser.Error, OSError):
            webbrowser.open(code.verification_uri_complete)
    return await poll_for_credential(gateway, code)


def _unlink(args: argparse.Namespace) -> int:
    path: Path = args.credential_file or default_credential_path()
    try:
        credential = load_credential(path)
        if credential is None:
            print(f"Not linked: no credential at {path}")
            return 0
        gateway = args.gateway or _gateway_of(credential)
        revoked = asyncio.run(unlink(gateway, credential.access_token))
        path.unlink(missing_ok=True)
    except (DeviceFlowError, OSError, ValueError) as exc:
        print(exc, file=sys.stderr)
        return 1
    machine = credential.machine_id
    print(f"Unlinked {machine}" if revoked else f"{machine} was already unlinked")
    return 0


def _synthetic_machine(args: argparse.Namespace) -> int:
    found = _machine_token(args)
    if found is None:
        return 2
    token, credential = found
    # A saved credential knows the gateway it was issued by.
    gateway = args.gateway or (_gateway_of(credential) if credential else DEFAULT_GATEWAY)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    def report(status: LinkStatus) -> None:
        detail = f" in {status.retry_in:.1f}s" if status.retry_in is not None else ""
        logging.info("link %s%s", status.state.value, detail)

    link = MachineLink(
        args.url or (credential.link_uri if credential and not args.gateway else link_url(gateway)),
        lambda: token,
        SyntheticSource(base_url=args.demo_base or (gateway if credential else f"{gateway}/demo")),
        f"max-connector-synthetic/{__version__}",
        on_status=report,
    )
    state = asyncio.run(link.run())
    return 0 if state.value == "stopped" else 1


def _machine_token(args: argparse.Namespace) -> tuple[str, MachineCredential | None] | None:
    """The token, and the saved credential when it came from --credential-file."""
    if args.credential_file is None:
        token = os.environ.get(args.token_env)
        if not token:
            print(
                f"Set {args.token_env} to the machine credential, or pass --credential-file.",
                file=sys.stderr,
            )
            return None
        return token, None
    try:
        credential = load_credential(args.credential_file)
    except (OSError, ValueError) as exc:
        print(exc, file=sys.stderr)
        return None
    if credential is None:
        print(f"No credential at {args.credential_file}. Run max-connector link.", file=sys.stderr)
        return None
    return credential.access_token, credential


def _gateway_of(credential: MachineCredential) -> str:
    """The gateway that issued a credential, from its link address: wss://host/link."""
    scheme, _, rest = credential.link_uri.partition("://")
    return gateway_origin(f"{'https' if scheme == 'wss' else 'http'}://{rest.split('/', 1)[0]}")


def _gateway_option(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--gateway",
        type=_gateway,
        default=None,
        metavar="URL",
        help=f"Defaults to the saved credential's gateway, or {DEFAULT_GATEWAY}.",
    )


def _credential_option(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--credential-file",
        type=_path,
        metavar="PATH",
        help="Defaults to max-connector/machine-credential in $XDG_CONFIG_HOME or ~/.config.",
    )


def _gateway(value: str) -> str:
    try:
        return gateway_origin(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(str(exc)) from None


def _name(value: str) -> str:
    name = value.strip()
    if not 0 < len(name) <= NAME_LIMIT:
        raise argparse.ArgumentTypeError(f"use 1 to {NAME_LIMIT} characters")
    return name


def _host_name() -> str:
    return socket.gethostname().partition(".")[0][:NAME_LIMIT] or "max-connector"


def _path(value: str) -> Path:
    return Path(value).expanduser()


if __name__ == "__main__":
    raise SystemExit(main())

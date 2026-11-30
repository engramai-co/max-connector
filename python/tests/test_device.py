from __future__ import annotations

import json
import socket
import stat
import threading
import urllib.parse
import webbrowser
from collections.abc import Iterator
from dataclasses import dataclass
from email.message import Message
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

from max_connector import __version__, cli
from max_connector.credentials import default_credential_path, load_credential, save_credential
from max_connector.device import (
    DeviceCode,
    DeviceFlowDenied,
    DeviceFlowError,
    DeviceFlowExpired,
    MachineCredential,
    gateway_origin,
    link_url,
    poll_for_credential,
    request_code,
    unlink,
)

TOKEN = "mc_synthetic"
MACHINE = "mch_synthetic"
LINK = "wss://connect.example/link"
CODE: dict[str, Any] = {
    "device_code": "device-synthetic",
    "user_code": "WDJB-MJHT",
    "verification_uri": "https://connect.example/device",
    "verification_uri_complete": "https://connect.example/device?code=WDJB-MJHT",
    "expires_in": 600,
    "interval": 5,
}
GRANTED: dict[str, Any] = {
    "access_token": TOKEN,
    "token_type": "Bearer",
    "machine_id": MACHINE,
    "link_uri": LINK,
}
APPROVED = (200, GRANTED)
PENDING = (400, {"error": "authorization_pending"})
SLOW_DOWN = (400, {"error": "slow_down"})

Reply = tuple[int, dict[str, Any] | None]


@dataclass(frozen=True)
class Seen:
    method: str
    path: str
    headers: Message
    body: bytes

    @property
    def form(self) -> dict[str, str]:
        return dict(urllib.parse.parse_qsl(self.body.decode()))


class FakeGateway(ThreadingHTTPServer):
    """The gateway's device-authorization endpoints, answering from a script.

    It refuses every link, so a machine that tries one stops as revoked.
    """

    def __init__(self) -> None:
        super().__init__(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server_address[1]}"
        self.seen: list[Seen] = []
        self.code_reply: Reply = (200, CODE)
        self.token_replies: list[Reply] = []
        self.unlink_reply: Reply = (204, None)

    def reply(self, path: str) -> Reply:
        if path == "/device/code":
            return self.code_reply
        if path == "/device/token":
            return self.token_replies.pop(0) if self.token_replies else PENDING
        if path == "/machine/unlink":
            return self.unlink_reply
        return 401, None

    def polls(self) -> list[Seen]:
        return [seen for seen in self.seen if seen.path == "/device/token"]

    def local(self, value: Any) -> Any:
        """Addresses on connect.example as this gateway gives them: on its own host."""
        if isinstance(value, str):
            socket_url = self.url.replace("http://", "ws://", 1)
            return value.replace("https://connect.example", self.url).replace(
                "wss://connect.example", socket_url
            )
        if isinstance(value, dict):
            return {key: self.local(item) for key, item in value.items()}
        return value


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"  # WebSocket clients read nothing older
    server: FakeGateway

    def do_GET(self) -> None:
        self.answer()

    def do_POST(self) -> None:
        self.answer()

    def answer(self) -> None:
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        self.server.seen.append(Seen(self.command, self.path, self.headers, body))
        status, payload = self.server.reply(self.path)
        data = b"" if payload is None else json.dumps(self.server.local(payload)).encode()
        self.send_response(status)
        if payload is not None:
            self.send_header("Content-Type", "application/json")
        if 300 <= status < 400:
            self.send_header("Location", "/elsewhere")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(data)
        self.close_connection = True

    def log_message(self, *args: object) -> None:
        """Keep test output quiet."""


class FakeTime:
    """A monotonic clock that moves only when the code under test sleeps."""

    def __init__(self) -> None:
        self.now = 100.0
        self.sleeps: list[float] = []

    def clock(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds


@pytest.fixture
def gateway() -> Iterator[FakeGateway]:
    server = FakeGateway()
    thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01})
    thread.start()
    try:
        yield server
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


@pytest.fixture
def fake_time() -> FakeTime:
    return FakeTime()


async def poll(gateway: FakeGateway, time: FakeTime, **changes: Any) -> MachineCredential:
    code = DeviceCode(**(CODE | changes))
    return await poll_for_credential(gateway.url, code, sleep=time.sleep, clock=time.clock)


# Requesting a code


async def test_requests_a_code(gateway):
    code = await request_code(gateway.url, name="Test Mac", app="max-connector/0.1.0")
    assert code == DeviceCode(**gateway.local(CODE))
    assert "device-synthetic" not in repr(code)
    [seen] = gateway.seen
    assert (seen.method, seen.path) == ("POST", "/device/code")
    assert seen.form == {
        "client_id": "max-connector",
        "name": "Test Mac",
        "app": "max-connector/0.1.0",
    }
    assert seen.headers["Content-Type"] == "application/x-www-form-urlencoded"
    assert seen.headers["Accept"] == "application/json"
    assert seen.headers["User-Agent"] == f"max-connector/{__version__}"


async def test_refuses_addresses_off_the_gateway(gateway, fake_time):
    elsewhere = "https://elsewhere.example/device?code=WDJB-MJHT"
    gateway.code_reply = (200, CODE | {"verification_uri_complete": elsewhere})
    with pytest.raises(DeviceFlowError, match="unexpected answer"):
        await request_code(gateway.url, name="Test Mac", app="max-connector/0.1.0")
    gateway.token_replies = [(200, GRANTED | {"link_uri": "wss://elsewhere.example/link"})]
    with pytest.raises(DeviceFlowError, match="unexpected answer"):
        await poll(gateway, fake_time)


@pytest.mark.parametrize(
    ("reply", "message"),
    [
        (
            (400, {"error": "invalid_request", "error_description": "Name is too long."}),
            "refused the request: Name is too long",
        ),
        (
            (401, {"error": "invalid_client", "error_description": "Unknown client."}),
            "refused the request: Unknown client",
        ),
        (
            (401, {"error": "invalid_client", "error_description": "\x1b[2JUnknown client."}),
            "refused the request: invalid_client",
        ),
        ((429, None), r"busy \(HTTP 429\)"),
        ((503, None), r"unavailable \(HTTP 503\)"),
        ((302, None), "answered HTTP 302"),
        ((200, {"device_code": "device-synthetic"}), "unexpected answer"),
        ((200, CODE | {"verification_uri_complete": "javascript:alert(1)"}), "unexpected answer"),
        ((200, CODE | {"interval": -1}), "unexpected answer"),
    ],
)
async def test_a_failed_code_request_says_why(gateway, reply, message):
    gateway.code_reply = reply
    with pytest.raises(DeviceFlowError, match=message):
        await request_code(gateway.url, name="Test Mac", app="max-connector/0.1.0")
    assert len(gateway.seen) == 1


async def test_an_unreachable_gateway_fails_clearly():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    with pytest.raises(DeviceFlowError, match="Could not reach the gateway"):
        await request_code(f"http://127.0.0.1:{port}", name="Test Mac", app="max-connector/0.1.0")


# Polling for the credential


async def test_polls_until_approved_and_slows_down_when_asked(gateway, fake_time):
    gateway.token_replies = [PENDING, SLOW_DOWN, PENDING, APPROVED]
    credential = await poll(gateway, fake_time)
    assert credential == MachineCredential(TOKEN, MACHINE, gateway.local(LINK))
    assert TOKEN not in repr(credential)
    assert fake_time.sleeps == [5, 5, 10, 10]
    assert [seen.form for seen in gateway.polls()] == 4 * [
        {
            "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
            "device_code": "device-synthetic",
            "client_id": "max-connector",
        }
    ]


async def test_a_denial_ends_the_flow(gateway, fake_time):
    gateway.token_replies = [PENDING, (400, {"error": "access_denied"})]
    with pytest.raises(DeviceFlowDenied):
        await poll(gateway, fake_time)
    assert len(gateway.polls()) == 2


async def test_gives_up_when_the_code_runs_out(gateway, fake_time):
    with pytest.raises(DeviceFlowExpired):
        await poll(gateway, fake_time, expires_in=12)
    assert fake_time.sleeps == [5, 5, 5]
    assert len(gateway.polls()) == 2


@pytest.mark.parametrize(
    ("error", "message"),
    [("expired_token", "expired before it was confirmed"), ("invalid_grant", "no longer valid")],
)
async def test_stops_when_the_gateway_says_the_code_expired(gateway, fake_time, error, message):
    gateway.token_replies = [PENDING, (400, {"error": error})]
    with pytest.raises(DeviceFlowExpired, match=message):
        await poll(gateway, fake_time)


@pytest.mark.parametrize(
    ("status", "error"), [(400, "unsupported_grant_type"), (401, "invalid_client")]
)
async def test_other_refusals_end_the_flow(gateway, fake_time, status, error):
    gateway.token_replies = [(status, {"error": error})]
    with pytest.raises(DeviceFlowError, match=error) as failed:
        await poll(gateway, fake_time)
    assert type(failed.value) is DeviceFlowError


async def test_backs_off_while_the_gateway_does_not_answer(gateway, fake_time):
    gateway.token_replies = [(503, None), (429, None), PENDING, APPROVED]
    assert (await poll(gateway, fake_time)).machine_id == MACHINE
    assert fake_time.sleeps == [5, 10, 20, 5]


async def test_gives_up_after_several_unanswered_polls(gateway, fake_time):
    gateway.token_replies = 4 * [(502, None)]
    with pytest.raises(DeviceFlowError, match=r"HTTP 502"):
        await poll(gateway, fake_time)
    assert fake_time.sleeps == [5, 10, 20, 40]


@pytest.mark.parametrize(
    "granted",
    [
        GRANTED | {"link_uri": "ws://connect.example/link"},
        GRANTED | {"token_type": "mac"},
        GRANTED | {"access_token": "mc_synthetic two"},
        {key: value for key, value in GRANTED.items() if key != "machine_id"},
    ],
)
async def test_rejects_an_unusable_credential(gateway, fake_time, granted):
    gateway.token_replies = [(200, granted)]
    with pytest.raises(DeviceFlowError, match="unexpected answer"):
        await poll(gateway, fake_time)


# Unlinking


async def test_unlink_revokes_the_credential(gateway):
    assert await unlink(gateway.url, TOKEN) is True
    [seen] = gateway.seen
    assert (seen.method, seen.path, seen.body) == ("POST", "/machine/unlink", b"")
    assert seen.headers["Authorization"] == f"Bearer {TOKEN}"


async def test_unlink_reports_an_unknown_credential(gateway):
    gateway.unlink_reply = (401, None)
    assert await unlink(gateway.url, TOKEN) is False


@pytest.mark.parametrize("status", [307, 403, 500])
async def test_unlink_fails_on_any_other_answer_and_never_follows_redirects(gateway, status):
    gateway.unlink_reply = (status, None)
    with pytest.raises(DeviceFlowError):
        await unlink(gateway.url, TOKEN)
    assert [seen.path for seen in gateway.seen] == ["/machine/unlink"]


async def test_unlink_refuses_a_malformed_credential(gateway):
    with pytest.raises(ValueError, match="malformed"):
        await unlink(gateway.url, f"{TOKEN}\r\nX-Injected: yes")
    assert gateway.seen == []


# Gateway addresses


@pytest.mark.parametrize(
    ("address", "origin", "link"),
    [
        (
            "https://connect.tradingmax.engramai.co",
            "https://connect.tradingmax.engramai.co",
            "wss://connect.tradingmax.engramai.co/link",
        ),
        (
            "https://Connect.Example:8443/",
            "https://connect.example:8443",
            "wss://connect.example:8443/link",
        ),
        ("http://127.0.0.1:8787", "http://127.0.0.1:8787", "ws://127.0.0.1:8787/link"),
        ("http://localhost:8787/", "http://localhost:8787", "ws://localhost:8787/link"),
        ("http://[::1]:8787", "http://[::1]:8787", "ws://[::1]:8787/link"),
    ],
)
def test_accepts_https_and_loopback_gateways(address, origin, link):
    assert gateway_origin(address) == origin
    assert link_url(address) == link


@pytest.mark.parametrize(
    "address",
    [
        "http://connect.tradingmax.engramai.co",
        "http://192.168.1.10:8787",
        "wss://connect.tradingmax.engramai.co",
        "ftp://connect.example",
        "connect.tradingmax.engramai.co",
        "https://connect.example/link",
        "https://connect.example?next=/",
        "https://someone@connect.example",
        "https://connect.example:port",
        "https://",
        "",
    ],
)
def test_rejects_other_gateways(address):
    with pytest.raises(ValueError, match="https://"):
        link_url(address)


# Keeping the credential


def test_keeps_the_credential_private_to_its_owner(tmp_path):
    path = tmp_path / "config" / "max-connector" / "machine-credential"
    credential = MachineCredential(TOKEN, MACHINE, LINK)
    assert save_credential(credential, path) == path
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert stat.S_IMODE(path.parent.stat().st_mode) == 0o700
    assert load_credential(path) == credential
    replacement = MachineCredential("mc_replacement", "mch_replacement", LINK)
    save_credential(replacement, path)
    assert load_credential(path) == replacement
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert [entry.name for entry in path.parent.iterdir()] == ["machine-credential"]


def test_reads_no_credential_from_a_missing_or_foreign_file(tmp_path):
    assert load_credential(tmp_path / "missing") is None
    foreign = tmp_path / "foreign"
    for text in ("not json", "[]", json.dumps({"access_token": TOKEN})):
        foreign.write_text(text)
        with pytest.raises(ValueError, match="does not hold a machine credential"):
            load_credential(foreign)


def test_the_default_path_follows_xdg(monkeypatch, tmp_path):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    assert default_credential_path() == tmp_path / "xdg" / "max-connector" / "machine-credential"
    monkeypatch.setenv("XDG_CONFIG_HOME", "relative")
    monkeypatch.setenv("HOME", str(tmp_path))
    assert (
        default_credential_path() == tmp_path / ".config" / "max-connector" / "machine-credential"
    )


# Command line


def command(name: str, gateway: FakeGateway, path: Path, *extra: str) -> list[str]:
    return [name, "--gateway", gateway.url, "--credential-file", str(path), *extra]


@pytest.mark.parametrize("browser", [False, True])
def test_link_saves_the_credential_without_showing_it(
    gateway, tmp_path, capsys, monkeypatch, browser
):
    opened: list[str] = []
    monkeypatch.setattr(webbrowser, "open", opened.append)
    gateway.code_reply = (200, CODE | {"interval": 0})
    gateway.token_replies = [PENDING, APPROVED]
    path = tmp_path / "max-connector" / "machine-credential"
    extra = ["--name", "Test Mac", *([] if browser else ["--no-browser"])]
    assert cli.main(command("link", gateway, path, *extra)) == 0
    out, err = capsys.readouterr()
    assert out.splitlines() == [
        f"Confirm code WDJB-MJHT at {gateway.local(CODE['verification_uri_complete'])}",
        f"Linked {MACHINE}. Credential saved to {path}",
    ]
    assert err == ""
    assert opened == ([gateway.local(CODE["verification_uri_complete"])] if browser else [])
    assert load_credential(path) == MachineCredential(TOKEN, MACHINE, gateway.local(LINK))
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert gateway.seen[0].form["name"] == "Test Mac"


def test_link_reports_a_denial_in_one_line(gateway, tmp_path, capsys, monkeypatch):
    monkeypatch.setattr(socket, "gethostname", lambda: "Test-Mac.local")
    gateway.code_reply = (200, CODE | {"interval": 0})
    gateway.token_replies = [(400, {"error": "access_denied"})]
    path = tmp_path / "machine-credential"
    assert cli.main(command("link", gateway, path, "--no-browser")) == 1
    assert capsys.readouterr().err == "Linking was denied.\n"
    assert not path.exists()
    assert gateway.seen[0].form["name"] == "Test-Mac"


def test_link_checks_the_credential_file_before_asking_for_a_code(gateway, tmp_path, capsys):
    assert cli.main(command("link", gateway, tmp_path, "--no-browser")) == 1
    assert capsys.readouterr().err == f"Cannot write a credential to {tmp_path}.\n"
    assert gateway.seen == []


def test_link_refuses_an_insecure_gateway(capsys):
    with pytest.raises(SystemExit) as stopped:
        cli.main(["link", "--gateway", "http://connect.example"])
    assert stopped.value.code == 2
    assert "--gateway: Use an https://" in capsys.readouterr().err


def test_unlink_revokes_then_deletes_the_credential(gateway, tmp_path, capsys):
    path = tmp_path / "machine-credential"
    save_credential(MachineCredential(TOKEN, MACHINE, LINK), path)
    assert cli.main(command("unlink", gateway, path)) == 0
    assert not path.exists()
    assert cli.main(command("unlink", gateway, path)) == 0
    out, err = capsys.readouterr()
    assert out.splitlines() == [f"Unlinked {MACHINE}", f"Not linked: no credential at {path}"]
    assert TOKEN not in out + err
    [seen] = gateway.seen
    assert seen.headers["Authorization"] == f"Bearer {TOKEN}"


def test_unlink_forgets_a_credential_the_gateway_no_longer_knows(gateway, tmp_path, capsys):
    gateway.unlink_reply = (401, None)
    path = tmp_path / "machine-credential"
    save_credential(MachineCredential(TOKEN, MACHINE, LINK), path)
    assert cli.main(command("unlink", gateway, path)) == 0
    assert not path.exists()
    assert capsys.readouterr().out == f"{MACHINE} was already unlinked\n"


def test_unlink_keeps_the_credential_when_the_gateway_fails(gateway, tmp_path, capsys):
    gateway.unlink_reply = (500, None)
    path = tmp_path / "machine-credential"
    save_credential(MachineCredential(TOKEN, MACHINE, LINK), path)
    assert cli.main(command("unlink", gateway, path)) == 1
    assert path.exists()
    assert capsys.readouterr().err == "The gateway is unavailable (HTTP 500).\n"


def test_synthetic_machine_prefers_the_credential_file(gateway, tmp_path, monkeypatch):
    monkeypatch.setenv("MAX_CONNECTOR_TOKEN", "machine-demo")
    path = tmp_path / "machine-credential"
    save_credential(MachineCredential(TOKEN, MACHINE, LINK), path)
    assert cli.main(command("synthetic-machine", gateway, path)) == 1
    [seen] = gateway.seen
    assert (seen.method, seen.path) == ("GET", "/link")
    assert seen.headers["Authorization"] == f"Bearer {TOKEN}"


def test_synthetic_machine_needs_a_credential(tmp_path, capsys, monkeypatch):
    monkeypatch.delenv("MAX_CONNECTOR_TOKEN", raising=False)
    missing = tmp_path / "missing"
    assert cli.main(["synthetic-machine"]) == 2
    assert cli.main(["synthetic-machine", "--credential-file", str(missing)]) == 2
    assert capsys.readouterr().err.splitlines() == [
        "Set MAX_CONNECTOR_TOKEN to the machine credential, or pass --credential-file.",
        f"No credential at {missing}. Run max-connector link.",
    ]

"""Link a machine to a Max Connect account with OAuth device authorization (RFC 8628).

The machine asks the gateway for a code, the user confirms it in a browser where they are
signed in, and the machine polls until the gateway hands over its credential, exactly once.
HTTP uses the standard library. Nothing here logs or prints a device code or a credential.
"""

from __future__ import annotations

import asyncio
import ipaddress
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from http.client import HTTPException
from typing import Any, TypeGuard

from . import __version__

DEFAULT_GATEWAY = "https://connect.tradingmax.engramai.co"
CLIENT_ID = "max-connector"
DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"
USER_AGENT = f"max-connector/{__version__}"
TIMEOUT_SECONDS = 15
SLOW_DOWN_SECONDS = 5
UNANSWERED_POLLS = 3
MAX_BODY_BYTES = 64 * 1024

# Visible ASCII: safe in an HTTP header and on a terminal.
_VISIBLE = re.compile(r"[!-~]{1,4096}")
_LINE = re.compile(r"[ -~]{1,200}")
_EXPIRED = "The code expired before it was confirmed."
_SPENT = "The code is no longer valid."
_UNEXPECTED = "The gateway sent an unexpected answer."


class DeviceFlowError(Exception):
    """Linking failed. The message is short and safe to show."""


class DeviceFlowDenied(DeviceFlowError):
    """The user declined the link."""


class DeviceFlowExpired(DeviceFlowError):
    """The code expired before anyone confirmed it, or was already used."""


class _Unavailable(DeviceFlowError):
    """No usable answer: the network failed, or the gateway is busy or down."""


@dataclass(frozen=True)
class DeviceCode:
    """A pending link. Show `user_code` and the address; keep `device_code` private."""

    device_code: str = field(repr=False)
    user_code: str
    verification_uri: str
    verification_uri_complete: str
    expires_in: int
    interval: int

    def __post_init__(self) -> None:
        if not (
            _visible(self.device_code)
            and _visible(self.user_code)
            and _allowed(self.verification_uri, "https", "http")
            and _allowed(self.verification_uri_complete, "https", "http")
            and _seconds(self.expires_in, minimum=1)
            and _seconds(self.interval, minimum=0)
        ):
            raise ValueError("Not a valid device code.")


@dataclass(frozen=True)
class MachineCredential:
    """What the machine presents on its link. Never log or print `access_token`."""

    access_token: str = field(repr=False)
    machine_id: str
    link_uri: str

    def __post_init__(self) -> None:
        if not (
            _visible(self.access_token)
            and _visible(self.machine_id)
            and _allowed(self.link_uri, "wss", "ws")
        ):
            raise ValueError("Not a valid machine credential.")


def gateway_origin(gateway: str) -> str:
    """The gateway's origin, such as https://connect.tradingmax.engramai.co.

    Raises ValueError unless it is https, or http on this machine for development.
    """
    parts = _split(gateway.strip(), "https", "http")
    if parts is None or parts.path not in ("", "/") or parts.query or parts.fragment:
        raise ValueError(
            f"Use an https:// gateway address such as {DEFAULT_GATEWAY}, "
            "or http:// on this machine."
        )
    return f"{parts.scheme}://{parts.netloc.lower()}"


def link_url(gateway: str) -> str:
    """Where the machine opens its link: https://host becomes wss://host/link."""
    scheme, rest = gateway_origin(gateway).split("://", 1)
    return f"{'wss' if scheme == 'https' else 'ws'}://{rest}/link"


async def request_code(
    gateway: str, *, name: str, app: str, client_id: str = CLIENT_ID
) -> DeviceCode:
    """Ask the gateway for a code that the user confirms in their browser."""
    form = {"client_id": client_id, "name": name, "app": app}
    status, payload = await _post(f"{gateway_origin(gateway)}/device/code", form)
    if status != 200:
        raise _refused(status, payload)
    uri = payload.get("verification_uri")
    try:
        code = DeviceCode(
            device_code=payload["device_code"],
            user_code=payload["user_code"],
            verification_uri=uri,
            verification_uri_complete=payload.get("verification_uri_complete", uri),
            expires_in=payload["expires_in"],
            interval=payload.get("interval", 5),
        )
    except (KeyError, ValueError):
        raise DeviceFlowError(_UNEXPECTED) from None
    # The user signs in where this points, so it must be the gateway itself.
    if not (_on(gateway, code.verification_uri) and _on(gateway, code.verification_uri_complete)):
        raise DeviceFlowError(_UNEXPECTED)
    return code


async def poll_for_credential(
    gateway: str,
    code: DeviceCode,
    *,
    client_id: str = CLIENT_ID,
    sleep: Callable[[float], Awaitable[object]] = asyncio.sleep,
    clock: Callable[[], float] = time.monotonic,
) -> MachineCredential:
    """Wait until the user confirms the code, then return the machine credential.

    Waits `interval` seconds before each poll, five more after every `slow_down`, and
    doubles the wait while the gateway gives no answer (RFC 8628, section 3.5). Raises
    DeviceFlowDenied if the user declines, DeviceFlowExpired once the code runs out and
    DeviceFlowError for anything else, including several unanswered polls in a row.
    """
    url = f"{gateway_origin(gateway)}/device/token"
    form = {"grant_type": DEVICE_GRANT, "device_code": code.device_code, "client_id": client_id}
    deadline = clock() + code.expires_in
    interval = code.interval
    unanswered = 0
    while True:
        await sleep(interval * 2**unanswered)
        if clock() >= deadline:
            raise DeviceFlowExpired(_EXPIRED)
        try:
            status, payload = await _post(url, form)
        except _Unavailable:
            unanswered += 1
            if unanswered > UNANSWERED_POLLS:
                raise
            continue
        unanswered = 0
        if status == 200:
            credential = _credential(payload)
            if not _on(gateway, credential.link_uri):
                raise DeviceFlowError(_UNEXPECTED)
            return credential
        error = payload.get("error")
        if error == "slow_down":
            interval += SLOW_DOWN_SECONDS
        elif error == "access_denied":
            raise DeviceFlowDenied("Linking was denied.")
        elif error == "expired_token":
            raise DeviceFlowExpired(_EXPIRED)
        elif error == "invalid_grant":
            raise DeviceFlowExpired(_SPENT)
        elif error != "authorization_pending":
            raise _refused(status, payload)


async def unlink(gateway: str, credential: str) -> bool:
    """Revoke the credential and close its link. False if the gateway does not know it."""
    if not _visible(credential):
        raise ValueError("The machine credential is malformed.")
    status, payload = await _post(f"{gateway_origin(gateway)}/machine/unlink", token=credential)
    if status == 401:
        return False
    if 200 <= status < 300:
        return True
    raise _refused(status, payload)


def _credential(payload: Mapping[str, Any]) -> MachineCredential:
    try:
        if str(payload.get("token_type", "Bearer")).lower() != "bearer":
            raise ValueError("not a bearer token")
        return MachineCredential(
            access_token=payload["access_token"],
            machine_id=payload["machine_id"],
            link_uri=payload["link_uri"],
        )
    except (KeyError, ValueError):
        raise DeviceFlowError(_UNEXPECTED) from None


def _refused(status: int, payload: Mapping[str, Any]) -> DeviceFlowError:
    for key in ("error_description", "error"):
        detail = payload.get(key)
        if isinstance(detail, str) and _LINE.fullmatch(detail):
            return DeviceFlowError(f"The gateway refused the request: {detail.rstrip('.')}.")
    return DeviceFlowError(f"The gateway answered HTTP {status}.")


async def _post(
    url: str, form: Mapping[str, str] | None = None, *, token: str | None = None
) -> tuple[int, dict[str, Any]]:
    return await asyncio.to_thread(_post_now, url, form or {}, token)


def _post_now(url: str, form: Mapping[str, str], token: str | None) -> tuple[int, dict[str, Any]]:
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
    if token is not None:
        headers["Authorization"] = f"Bearer {token}"
    data = urllib.parse.urlencode(form).encode()
    # The URL comes from gateway_origin: https, or http on this machine.
    request = urllib.request.Request(url, data=data, headers=headers, method="POST")  # noqa: S310
    try:
        status, body = _exchange(request, _loopback(urllib.parse.urlsplit(url).hostname or ""))
    except (OSError, HTTPException) as exc:
        reason = getattr(exc, "reason", None) or exc
        raise _Unavailable(f"Could not reach the gateway: {reason}.") from exc
    if status == 429:
        raise _Unavailable("The gateway is busy (HTTP 429).")
    if status >= 500:
        raise _Unavailable(f"The gateway is unavailable (HTTP {status}).")
    return status, _object(body)


def _exchange(request: urllib.request.Request, loopback: bool) -> tuple[int, bytes]:
    handlers: list[urllib.request.BaseHandler] = [_NoRedirect()]
    if loopback:
        handlers.append(urllib.request.ProxyHandler({}))
    opener = urllib.request.build_opener(*handlers)
    try:
        with opener.open(request, timeout=TIMEOUT_SECONDS) as response:
            return response.status, response.read(MAX_BODY_BYTES)
    except urllib.error.HTTPError as exc:
        with exc:
            return exc.code, exc.read(MAX_BODY_BYTES)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never follow a redirect: it would carry the credential to another address."""

    def redirect_request(self, *args: object, **kwargs: object) -> None:
        return None


def _object(body: bytes) -> dict[str, Any]:
    try:
        value = json.loads(body)
    except (ValueError, RecursionError):
        return {}
    return value if isinstance(value, dict) else {}


def _visible(value: object) -> TypeGuard[str]:
    return isinstance(value, str) and _VISIBLE.fullmatch(value) is not None


def _seconds(value: object, *, minimum: int) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= minimum


def _allowed(url: object, secure: str, local: str) -> bool:
    return _visible(url) and _split(url, secure, local) is not None


def _on(gateway: str, url: str) -> bool:
    """Whether an address the gateway returned is on the gateway's own host."""
    host = urllib.parse.urlsplit(gateway_origin(gateway)).netloc
    return urllib.parse.urlsplit(url).netloc.lower() == host


def _split(url: str, secure: str, local: str) -> urllib.parse.SplitResult | None:
    """The parts of a `secure` URL, or of a `local` one on this machine; None otherwise."""
    try:
        parts = urllib.parse.urlsplit(url)
        host = parts.hostname
        _ = parts.port  # a malformed port raises ValueError
    except ValueError:
        return None
    if not host or "@" in parts.netloc:
        return None
    if parts.scheme == secure or (parts.scheme == local and _loopback(host)):
        return parts
    return None


def _loopback(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False

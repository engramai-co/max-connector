"""The machine side of the link: one outbound WebSocket from Trading Max to the gateway.

Nothing listens on the machine. The link reconnects by itself with capped exponential
backoff and jitter, and stops only when the gateway says the App is outdated, the
credential was revoked or another machine replaced this one.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import random
import time
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass, field
from enum import StrEnum

from pydantic import ValidationError
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed, InvalidHandshake, InvalidStatus

from .contract.link import (
    MAX_MESSAGE_BYTES,
    PING,
    PONG,
    Call,
    CloseCode,
    Failure,
    Hello,
    Result,
    Welcome,
)
from .contract.tools import TOOLS, TOOLS_BY_NAME
from .runtime import Source, dispatch

log = logging.getLogger(__name__)

# websockets logs handshake headers, including the credential, and every frame at
# DEBUG. Its records go to this logger, which never goes below INFO.
WIRE_LOG = logging.getLogger("max_connector.wire")
WIRE_LOG.setLevel(logging.INFO)

WRITE_REPLAY_SECONDS = 600
WRITE_REPLAY_LIMIT = 256


class LinkState(StrEnum):
    CONNECTING = "connecting"
    CONNECTED = "connected"
    RECONNECTING = "reconnecting"
    OUTDATED = "outdated"
    REVOKED = "revoked"
    REPLACED = "replaced"
    STOPPED = "stopped"


TERMINAL_CLOSE = {
    CloseCode.MACHINE_OUTDATED: LinkState.OUTDATED,
    CloseCode.CREDENTIAL_REVOKED: LinkState.REVOKED,
    CloseCode.REPLACED: LinkState.REPLACED,
}


@dataclass(frozen=True)
class LinkStatus:
    state: LinkState
    account: str | None = None
    retry_in: float | None = None
    #: Why the link is reconnecting or stopped, such as `network` or `credential_refused`.
    reason: str | None = None
    #: When this status began, as a Unix time.
    since: float = field(default_factory=time.time)


def backoff(attempt: int, *, base: float = 1.0, cap: float = 60.0) -> float:
    """Capped exponential backoff with jitter: between half and all of the step."""
    step = min(cap, base * 2 ** min(attempt, 16))
    return step * (0.5 + random.random() / 2)  # noqa: S311 - jitter, not security


def _terminal(exc: ConnectionClosed) -> LinkState | None:
    code = exc.rcvd.code if exc.rcvd is not None else None
    return TERMINAL_CLOSE.get(code) if code is not None else None


REASONS = {
    LinkState.OUTDATED: "machine_outdated",
    LinkState.REVOKED: "credential_revoked",
    LinkState.REPLACED: "replaced",
}


class MachineLink:
    """One outbound link. Create a new one to link again after it stops.

    `stop()` closes the link within `close_timeout`; cancel the task returned by
    `asyncio.create_task(link.run())` to stop at once, for example while it connects.
    """

    def __init__(
        self,
        url: str,
        credential: Callable[[], str],
        source: Source,
        app: str,
        *,
        concurrency: int = 4,
        on_status: Callable[[LinkStatus], None] | None = None,
        open_timeout: float = 15.0,
        close_timeout: float = 2.0,
        stable_after: float = 60.0,
        backoff_base: float = 1.0,
        backoff_cap: float = 60.0,
        heartbeat: float | None = None,
    ) -> None:
        self._url = url
        self._credential = credential
        self._source = source
        self._app = app
        self._concurrency = concurrency
        self._slots = asyncio.Semaphore(concurrency)
        self._on_status = on_status
        self._open_timeout = open_timeout
        self._close_timeout = close_timeout
        self._stable_after = stable_after
        self._backoff_base = backoff_base
        self._backoff_cap = backoff_cap
        self._heartbeat_override = heartbeat
        self._stop = asyncio.Event()
        self._socket: ClientConnection | None = None
        self._last_pong = 0.0
        self._writes: OrderedDict[str, tuple[float, Result | Failure]] = OrderedDict()
        self.status = LinkStatus(LinkState.STOPPED)

    async def run(self) -> LinkState:
        """Keep the link up until stopped or told to stop for good."""
        attempt = 0
        while not self._stop.is_set():
            self._emit(LinkStatus(LinkState.CONNECTING))
            started = time.monotonic()
            reason = "network"
            try:
                terminal = await self._connect_once()
            except InvalidStatus as exc:
                if exc.response.status_code in (401, 403):
                    return self._finish(LinkState.REVOKED, "credential_refused")
                log.warning("link refused with HTTP %s", exc.response.status_code)
                reason = f"http_{exc.response.status_code}"
            except ConnectionClosed as exc:
                terminal = _terminal(exc)
                if terminal is not None:
                    return self._finish(terminal, REASONS[terminal])
                reason = "closed"
            except (OSError, TimeoutError, InvalidHandshake) as exc:
                log.info("link unavailable: %s", type(exc).__name__)
            else:
                if terminal is not None:
                    return self._finish(terminal, REASONS[terminal])
                reason = "closed"
            if self._stop.is_set():
                break
            if time.monotonic() - started >= self._stable_after:
                attempt = 0
            delay = backoff(attempt, base=self._backoff_base, cap=self._backoff_cap)
            attempt += 1
            self._emit(LinkStatus(LinkState.RECONNECTING, retry_in=delay, reason=reason))
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._stop.wait(), timeout=delay)
        return self._finish(LinkState.STOPPED)

    async def stop(self) -> None:
        self._stop.set()
        socket = self._socket
        if socket is not None:
            with contextlib.suppress(Exception):
                await socket.close(code=1001, reason="stopped")

    async def _connect_once(self) -> LinkState | None:
        headers = {"Authorization": f"Bearer {self._credential()}"}
        async with connect(
            self._url,
            additional_headers=headers,
            user_agent_header=self._app,
            open_timeout=self._open_timeout,
            close_timeout=self._close_timeout,
            ping_interval=None,
            max_size=MAX_MESSAGE_BYTES,
            logger=WIRE_LOG,
        ) as socket:
            self._socket = socket
            try:
                return await self._session(socket)
            finally:
                self._socket = None

    async def _session(self, socket: ClientConnection) -> LinkState | None:
        hello = Hello(
            app=self._app, tools=[tool.name for tool in TOOLS], concurrency=self._concurrency
        )
        await socket.send(hello.model_dump_json())
        try:
            welcome = Welcome.model_validate_json(
                await asyncio.wait_for(socket.recv(), timeout=self._open_timeout)
            )
        except ValidationError:
            await socket.close(code=CloseCode.PROTOCOL_ERROR, reason="expected welcome")
            return None
        self._emit(LinkStatus(LinkState.CONNECTED, account=welcome.account))
        seconds = self._heartbeat_override or welcome.heartbeat_seconds
        heartbeat = asyncio.create_task(self._heartbeat(socket, seconds))
        answering: set[asyncio.Task[None]] = set()
        try:
            async for raw in socket:
                if raw == PONG:
                    self._last_pong = time.monotonic()
                    continue
                received = time.monotonic()
                try:
                    call = Call.model_validate_json(raw)
                except ValidationError:
                    log.warning("link ignored a message that is not a call")
                    continue
                task = asyncio.create_task(self._answer(socket, call, received))
                answering.add(task)
                task.add_done_callback(answering.discard)
        except ConnectionClosed as exc:
            return _terminal(exc)
        finally:
            heartbeat.cancel()
            for task in answering:
                task.cancel()
        return TERMINAL_CLOSE.get(socket.close_code) if socket.close_code is not None else None

    async def _heartbeat(self, socket: ClientConnection, seconds: float) -> None:
        self._last_pong = time.monotonic()
        while True:
            await asyncio.sleep(seconds)
            if time.monotonic() - self._last_pong > seconds * 2.5:
                log.info("link heartbeat lost; reconnecting")
                await socket.close(code=1011, reason="heartbeat lost")
                return
            await socket.send(PING)

    async def _answer(self, socket: ClientConnection, call: Call, received: float) -> None:
        reply = self._replay(call)
        if reply is None:
            async with self._slots:
                reply = await dispatch(self._source, call, received=received)
            self._remember(call, reply)
        with contextlib.suppress(ConnectionClosed):
            await socket.send(reply.model_dump_json(exclude_none=True))

    def _replay(self, call: Call) -> Result | Failure | None:
        """A retried write returns the first answer instead of applying twice."""
        key = call.idempotency_key
        if key is None or TOOLS_BY_NAME[call.tool].read_only:
            return None
        entry = self._writes.get(key)
        if entry is None or entry[0] < time.monotonic():
            return None
        return entry[1].model_copy(update={"id": call.id})

    def _remember(self, call: Call, reply: Result | Failure) -> None:
        key = call.idempotency_key
        if key is None or TOOLS_BY_NAME[call.tool].read_only:
            return
        self._writes[key] = (time.monotonic() + WRITE_REPLAY_SECONDS, reply)
        while len(self._writes) > WRITE_REPLAY_LIMIT:
            self._writes.popitem(last=False)

    def _emit(self, status: LinkStatus) -> None:
        self.status = status
        if self._on_status is not None:
            try:
                self._on_status(status)
            except Exception:
                log.exception("link status callback failed")

    def _finish(self, state: LinkState, reason: str | None = None) -> LinkState:
        self._emit(LinkStatus(state, reason=reason))
        return state

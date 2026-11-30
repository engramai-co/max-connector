from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from collections.abc import AsyncIterator
from http import HTTPStatus

from websockets.asyncio.server import ServerConnection, serve
from websockets.http11 import Request, Response

from max_connector.contract.link import PING, PONG, Call, CloseCode, Hello, Welcome
from max_connector.machine import WIRE_LOG, LinkState, MachineLink, backoff
from max_connector.sources.synthetic import SyntheticSource

APP = "trading-max/1.97.0"
GRANT = {
    "agent": "agent_test",
    "agent_name": "Test agent",
    "scopes": ["portfolio.read", "memory.read", "memory.draft"],
}


class FakeGateway:
    """Plays the gateway's side of max.link.v0."""

    def __init__(
        self,
        *,
        close_after_welcome: int | None = None,
        close_on_hello: int | None = None,
        answer_pings: bool = True,
    ) -> None:
        self.close_after_welcome = close_after_welcome
        self.close_on_hello = close_on_hello
        self.answer_pings = answer_pings
        self.sessions = 0
        self.hellos: list[Hello] = []
        self.pings = 0
        self.connected = asyncio.Event()
        self.socket: ServerConnection | None = None
        self.replies: asyncio.Queue[str] = asyncio.Queue()

    def check(self, connection: ServerConnection, request: Request) -> Response | None:
        if request.headers.get("Authorization") != "Bearer good":
            return connection.respond(HTTPStatus.UNAUTHORIZED, "unauthorized\n")
        return None

    async def handler(self, socket: ServerConnection) -> None:
        self.sessions += 1
        self.hellos.append(Hello.model_validate_json(await socket.recv()))
        if self.close_on_hello is not None:
            await socket.close(code=self.close_on_hello, reason="test")
            return
        await socket.send(Welcome(account="acct_test").model_dump_json())
        if self.close_after_welcome is not None and self.sessions == 1:
            await socket.close(code=self.close_after_welcome, reason="test")
            return
        self.socket = socket
        self.connected.set()
        async for raw in socket:
            if raw == PING:
                self.pings += 1
                if self.answer_pings:
                    await socket.send(PONG)
                continue
            await self.replies.put(raw)

    async def call(self, tool: str, arguments: dict, *, call_id: str = "c_gateway1", key=None):
        assert self.socket is not None
        message = Call(
            id=call_id,
            tool=tool,
            arguments=arguments,
            grant=GRANT,
            deadline_ms=5000,
            idempotency_key=key,
        )
        await self.socket.send(message.model_dump_json(exclude_none=True))
        return json.loads(await asyncio.wait_for(self.replies.get(), 5))


@contextlib.asynccontextmanager
async def running(
    gateway: FakeGateway, *, token: str = "good", **options
) -> AsyncIterator[tuple[MachineLink, asyncio.Task[LinkState]]]:
    async with serve(gateway.handler, "127.0.0.1", 0, process_request=gateway.check) as server:
        port = server.sockets[0].getsockname()[1]
        link = MachineLink(
            f"ws://127.0.0.1:{port}/link",
            lambda: token,
            SyntheticSource(),
            APP,
            backoff_base=0.01,
            backoff_cap=0.05,
            stable_after=0.2,
            **options,
        )
        task = asyncio.create_task(link.run())
        try:
            yield link, task
        finally:
            await link.stop()
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(task, 5)


async def test_answers_calls_and_reports_status():
    gateway = FakeGateway()
    states: list[LinkState] = []
    async with running(gateway, on_status=lambda status: states.append(status.state)) as (
        link,
        task,
    ):
        await asyncio.wait_for(gateway.connected.wait(), 5)
        reply = await gateway.call("holding", {"ticker": "AMD"})
        assert reply["type"] == "result"
        assert reply["id"] == "c_gateway1"
        assert reply["pack"]["disclosure"] == "ratios"
        assert gateway.hellos[0].app == APP
        assert len(gateway.hellos[0].tools) == 10
        assert link.status.state is LinkState.CONNECTED
        assert link.status.account == "acct_test"
    assert await task is LinkState.STOPPED
    assert states[:2] == [LinkState.CONNECTING, LinkState.CONNECTED]
    assert states[-1] is LinkState.STOPPED


async def test_errors_travel_with_their_code():
    gateway = FakeGateway()
    async with running(gateway):
        await asyncio.wait_for(gateway.connected.wait(), 5)
        reply = await gateway.call("holding", {"ticker": "TSLA"})
        assert reply == {"type": "error", "id": "c_gateway1", "code": "not_held"}


async def test_reconnects_after_a_dropped_connection():
    gateway = FakeGateway(close_after_welcome=1011)
    async with running(gateway):
        await asyncio.wait_for(gateway.connected.wait(), 5)
        assert gateway.sessions == 2


async def test_stops_for_good_when_outdated():
    gateway = FakeGateway(close_on_hello=CloseCode.MACHINE_OUTDATED)
    async with running(gateway) as (link, task):
        assert await asyncio.wait_for(task, 5) is LinkState.OUTDATED
        assert link.status.reason == "machine_outdated"
    assert gateway.sessions == 1


async def test_stops_for_good_when_the_credential_is_refused():
    gateway = FakeGateway()
    async with running(gateway, token="revoked") as (link, task):
        assert await asyncio.wait_for(task, 5) is LinkState.REVOKED
        assert link.status.reason == "credential_refused"
    assert gateway.sessions == 0


def test_the_wire_log_never_shows_frames_or_headers():
    logging.getLogger().setLevel(logging.DEBUG)
    try:
        assert not WIRE_LOG.isEnabledFor(logging.DEBUG)
    finally:
        logging.getLogger().setLevel(logging.WARNING)


async def test_heartbeat_keeps_a_healthy_link():
    gateway = FakeGateway()
    async with running(gateway, heartbeat=0.05):
        await asyncio.wait_for(gateway.connected.wait(), 5)
        await asyncio.sleep(0.3)
        assert gateway.pings >= 2
        assert gateway.sessions == 1


async def test_lost_heartbeat_reconnects():
    gateway = FakeGateway(answer_pings=False)
    async with running(gateway, heartbeat=0.05):
        await asyncio.wait_for(gateway.connected.wait(), 5)
        for _ in range(50):
            if gateway.sessions >= 2:
                break
            await asyncio.sleep(0.05)
        assert gateway.sessions >= 2


async def test_a_retried_write_applies_once():
    gateway = FakeGateway()
    draft = {"ticker": "AMD", "title": "Accelerators", "thesis": "Data-centre demand."}
    async with running(gateway):
        await asyncio.wait_for(gateway.connected.wait(), 5)
        first = await gateway.call("draft_thesis", draft, call_id="c_first01", key="draft-key-1")
        again = await gateway.call("draft_thesis", draft, call_id="c_again01", key="draft-key-1")
        other = await gateway.call("draft_thesis", draft, call_id="c_other01", key="draft-key-2")
    assert again["id"] == "c_again01"
    assert again["pack"] == first["pack"]
    assert other["pack"]["facts"][0]["id"] != first["pack"]["facts"][0]["id"]


def test_backoff_is_capped_and_jittered():
    for attempt in range(40):
        step = min(60.0, 2.0**attempt)
        assert step / 2 <= backoff(attempt) <= step

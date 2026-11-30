"""Messages between Trading Max and the gateway over one WebSocket (`max.link.v0`).

Trading Max opens the socket and sends `hello`. The gateway answers `welcome`, then
sends `call` messages; Trading Max answers each with `result` or `error`. Trading Max
sends the exact text of `PING` every heartbeat and the gateway replies with `PONG`.
"""

from __future__ import annotations

from enum import IntEnum
from typing import Annotated, Any, Literal

from pydantic import Field

from .common import LINK_PROTOCOL, Disclosure, Model, Scope, ToolName
from .errors import ErrorCode
from .facts import FactPack

PING = '{"type":"ping"}'
PONG = '{"type":"pong"}'
HEARTBEAT_SECONDS = 20
MAX_MESSAGE_BYTES = 1 << 20

CallId = Annotated[str, Field(pattern=r"^c_[0-9A-Za-z_-]{6,64}$")]


class CloseCode(IntEnum):
    """WebSocket close codes the gateway uses. Trading Max stops retrying on these."""

    MACHINE_OUTDATED = 4001
    PROTOCOL_ERROR = 4002
    CREDENTIAL_REVOKED = 4003
    REPLACED = 4009


class Hello(Model):
    type: Literal["hello"] = "hello"
    protocol: Literal["max.link.v0"] = LINK_PROTOCOL
    contract: Literal["max.facts.v0"] = "max.facts.v0"
    app: str = Field(
        pattern=r"^[a-z0-9-]+/[0-9A-Za-z.+-]+$", description="Such as trading-max/1.97.0"
    )
    tools: list[ToolName] = Field(min_length=1)
    concurrency: int = Field(default=4, ge=1, le=16)


class Welcome(Model):
    type: Literal["welcome"] = "welcome"
    account: str = Field(min_length=1, max_length=64)
    heartbeat_seconds: int = Field(default=HEARTBEAT_SECONDS, ge=5, le=120)


class Grant(Model):
    """What the calling agent may see, as decided on Max Connect."""

    agent: str = Field(min_length=1, max_length=128)
    agent_name: str = Field(min_length=1, max_length=128)
    scopes: list[Scope]
    disclosure: Disclosure = "ratios"


class Call(Model):
    type: Literal["call"] = "call"
    id: CallId
    tool: ToolName
    arguments: dict[str, Any] = Field(default_factory=dict)
    grant: Grant
    deadline_ms: int = Field(ge=100, le=30_000)
    idempotency_key: str | None = Field(default=None, min_length=8, max_length=128)


class Result(Model):
    type: Literal["result"] = "result"
    id: CallId
    pack: FactPack


class Failure(Model):
    type: Literal["error"] = "error"
    id: CallId
    code: ErrorCode
    detail: str | None = Field(default=None, max_length=200)


MachineMessage = Annotated[Hello | Result | Failure, Field(discriminator="type")]
GatewayMessage = Annotated[Welcome | Call, Field(discriminator="type")]

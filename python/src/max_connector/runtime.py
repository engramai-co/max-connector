"""Answer one call: check scope and arguments, ask the source, filter, localise."""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Protocol

from pydantic import ValidationError

from .contract.common import Disclosure, Language, Model, ToolName
from .contract.errors import ErrorCode
from .contract.facts import FactPack, LocalizedText
from .contract.link import Call, Failure, Grant, Result
from .contract.tools import TOOLS_BY_NAME

log = logging.getLogger(__name__)


class ToolError(Exception):
    """A failure with a stable code that agents and the website can show."""

    def __init__(self, code: ErrorCode, detail: str | None = None) -> None:
        super().__init__(code)
        self.code: ErrorCode = code
        self.detail = detail


class Source(Protocol):
    """Where facts come from: Trading Max on a real machine, or synthetic data."""

    async def answer(self, tool: ToolName, arguments: Model, grant: Grant) -> FactPack: ...


def effective_disclosure(grant: Grant) -> Disclosure:
    """Amounts need both the grant's choice and the scope that allows it."""
    if grant.disclosure == "amounts" and "amounts.read" in grant.scopes:
        return "amounts"
    return "ratios"


def filter_pack(pack: FactPack, disclosure: Disclosure) -> FactPack:
    """Drop every fact that carries the user's money or quantities under `ratios`.

    A whole fact goes, not just its values, so its statement cannot carry a removed
    figure. Sources supply a ratio version of anything an agent should still see.
    """
    if disclosure == "amounts":
        return pack.model_copy(update={"disclosure": "amounts"})
    facts = [fact for fact in pack.facts if not fact.private]
    return FactPack.model_validate(
        pack.model_dump() | {"disclosure": "ratios", "facts": [f.model_dump() for f in facts]}
    )


def localize(pack: FactPack, language: Language | None) -> FactPack:
    if language is None:
        return pack

    def one(text: LocalizedText) -> dict[str, str | None]:
        chosen = getattr(text, language) or text.en or text.zh
        return {"en": chosen, "zh": None} if language == "en" else {"en": None, "zh": chosen}

    data = pack.model_dump()
    for fact, raw in zip(pack.facts, data["facts"], strict=True):
        raw["text"] = one(fact.text)
    return FactPack.model_validate(data)


async def dispatch(
    source: Source, call: Call, *, received: float | None = None
) -> Result | Failure:
    """Answer a call within its deadline. Never raises."""
    started = received if received is not None else time.monotonic()
    spec = TOOLS_BY_NAME[call.tool]
    if spec.scope not in call.grant.scopes:
        return Failure(id=call.id, code="scope_denied")
    try:
        arguments = spec.arguments.model_validate(call.arguments)
    except ValidationError as exc:
        fields = sorted({".".join(str(part) for part in error["loc"]) for error in exc.errors()})
        return Failure(id=call.id, code="invalid_arguments", detail=", ".join(fields)[:200])
    remaining = call.deadline_ms / 1000 - (time.monotonic() - started)
    if remaining <= 0:
        return Failure(id=call.id, code="deadline_exceeded")
    try:
        async with asyncio.timeout(remaining):
            pack = await source.answer(call.tool, arguments, call.grant)
    except TimeoutError:
        return Failure(id=call.id, code="deadline_exceeded")
    except ToolError as exc:
        return Failure(id=call.id, code=exc.code, detail=exc.detail)
    except Exception:
        log.exception("connector tool %s failed", call.tool)
        return Failure(id=call.id, code="internal_error")
    if pack.tool != call.tool:
        log.error("connector tool %s returned a pack for %s", call.tool, pack.tool)
        return Failure(id=call.id, code="internal_error")
    try:
        pack = filter_pack(pack, effective_disclosure(call.grant))
        pack = localize(pack, getattr(arguments, "language", None))
    except ValidationError:
        log.exception("connector tool %s returned an invalid pack", call.tool)
        return Failure(id=call.id, code="internal_error")
    return Result(id=call.id, pack=pack)

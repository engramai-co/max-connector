from __future__ import annotations

import asyncio

from max_connector.contract.link import Call, Failure, Grant, Result
from max_connector.runtime import ToolError, dispatch, effective_disclosure
from max_connector.sources.synthetic import SyntheticSource


def call(tool: str, grant: Grant, deadline_ms: int = 5000, **arguments) -> Call:
    return Call(
        id="c_testcall", tool=tool, arguments=arguments, grant=grant, deadline_ms=deadline_ms
    )


async def test_scope_is_checked_before_the_source(ratios_grant):
    grant = ratios_grant.model_copy(update={"scopes": ["memory.read"]})
    reply = await dispatch(SyntheticSource(), call("holding", grant, ticker="AMD"))
    assert isinstance(reply, Failure)
    assert reply.code == "scope_denied"


async def test_invalid_arguments_name_the_field(ratios_grant):
    reply = await dispatch(SyntheticSource(), call("holding", ratios_grant))
    assert isinstance(reply, Failure)
    assert reply.code == "invalid_arguments"
    assert reply.detail == "ticker"


async def test_ratios_drop_every_private_fact(ratios_grant):
    reply = await dispatch(SyntheticSource(), call("holding", ratios_grant, ticker="AMD"))
    assert isinstance(reply, Result)
    assert reply.pack.disclosure == "ratios"
    assert reply.pack.facts
    assert not any(fact.private for fact in reply.pack.facts)


async def test_amounts_need_the_scope_as_well_as_the_choice(amounts_grant):
    reply = await dispatch(SyntheticSource(), call("holding", amounts_grant, ticker="AMD"))
    assert isinstance(reply, Result)
    assert reply.pack.disclosure == "amounts"
    assert any(fact.private for fact in reply.pack.facts)
    without_scope = amounts_grant.model_copy(update={"scopes": ["portfolio.read"]})
    assert effective_disclosure(without_scope) == "ratios"


async def test_language_limits_statements(ratios_grant):
    reply = await dispatch(SyntheticSource(), call("brief", ratios_grant, language="zh"))
    assert isinstance(reply, Result)
    assert all(fact.text.zh and fact.text.en is None for fact in reply.pack.facts)


async def test_tool_errors_keep_their_code(ratios_grant):
    reply = await dispatch(SyntheticSource(), call("holding", ratios_grant, ticker="TSLA"))
    assert isinstance(reply, Failure)
    assert reply.code == "not_held"


class Slow:
    async def answer(self, tool, arguments, grant):
        await asyncio.sleep(1)


class Broken:
    async def answer(self, tool, arguments, grant):
        raise RuntimeError("boom")


class Unknown:
    async def answer(self, tool, arguments, grant):
        raise ToolError("snapshot_unavailable")


async def test_deadline_and_failures_are_contained(ratios_grant):
    slow = await dispatch(Slow(), call("brief", ratios_grant, deadline_ms=100))
    broken = await dispatch(Broken(), call("brief", ratios_grant))
    unknown = await dispatch(Unknown(), call("brief", ratios_grant))
    assert [slow.code, broken.code, unknown.code] == [
        "deadline_exceeded",
        "internal_error",
        "snapshot_unavailable",
    ]

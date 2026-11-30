from __future__ import annotations

import json

import pytest
from jsonschema import Draft202012Validator

from max_connector.contract.link import Call, Grant, Result
from max_connector.contract.tools import (
    BriefArgs,
    DraftThesisArgs,
    EventsArgs,
    ExposureArgs,
    HoldingArgs,
    PerformanceArgs,
    PreTradeCheckArgs,
    ThesesArgs,
    ThesisCheckArgs,
    VerifyArgs,
)
from max_connector.export import documents
from max_connector.runtime import ToolError, dispatch
from max_connector.sources.synthetic import EXPOSURE, HOLDINGS, SyntheticSource

SCHEMA = Draft202012Validator(documents()["facts.schema.json"])

CALLS = [
    ("brief", BriefArgs()),
    ("holding", HoldingArgs(ticker="AMD")),
    ("holding", HoldingArgs(ticker="VUAG", scope="isa")),
    ("exposure", ExposureArgs(by="sector")),
    ("exposure", ExposureArgs(by="company", lookthrough=False)),
    ("performance", PerformanceArgs(range="1Y")),
    ("performance", PerformanceArgs(range="YTD", benchmark="XYZ", scope="invest")),
    ("events", EventsArgs()),
    ("events", EventsArgs(ticker="AMD")),
    ("pre_trade_check", PreTradeCheckArgs(ticker="AMD", side="buy", weight_change=0.01)),
    ("pre_trade_check", PreTradeCheckArgs(ticker="SHEL", side="sell", weight_change=0.01)),
    ("pre_trade_check", PreTradeCheckArgs(ticker="NVDA", side="buy")),
    ("theses", ThesesArgs(status="all")),
    ("thesis_check", ThesisCheckArgs(ticker="AMD")),
]


@pytest.mark.parametrize(("tool", "arguments"), CALLS)
async def test_every_tool_returns_a_valid_pack(tool, arguments, amounts_grant):
    pack = await SyntheticSource().answer(tool, arguments, amounts_grant)
    assert pack.tool == tool
    assert pack.facts or pack.missing
    assert not list(SCHEMA.iter_errors(json.loads(pack.model_dump_json())))


@pytest.mark.parametrize(("tool", "arguments"), CALLS)
async def test_every_tool_survives_the_ratios_filter(tool, arguments, ratios_grant):
    call = Call(
        id="c_synthetic",
        tool=tool,
        arguments=arguments.model_dump(mode="json", exclude_none=True),
        grant=ratios_grant,
        deadline_ms=5000,
    )
    reply = await dispatch(SyntheticSource(), call)
    assert isinstance(reply, Result), reply
    assert not list(SCHEMA.iter_errors(json.loads(reply.pack.model_dump_json())))


def test_exposure_tables_add_up():
    for name, weights in EXPOSURE.items():
        if name != "company":
            assert sum(weights.values()) == pytest.approx(1.0, abs=1e-9)
    assert sum(h.weight for h in HOLDINGS) < 1


async def test_verify_returns_the_original_fact(amounts_grant, ratios_grant):
    source = SyntheticSource()
    holding = await source.answer("holding", HoldingArgs(ticker="AMD"), amounts_grant)
    public = next(fact for fact in holding.facts if not fact.private)
    private = next(fact for fact in holding.facts if fact.private)
    verified = await source.answer("verify", VerifyArgs(id=public.id), ratios_grant)
    assert verified.facts == [public]
    with pytest.raises(ToolError) as denied:
        await source.answer("verify", VerifyArgs(id=private.id), ratios_grant)
    assert denied.value.code == "scope_denied"
    with pytest.raises(ToolError) as unknown:
        await source.answer("verify", VerifyArgs(id="ev_000000000000"), ratios_grant)
    assert unknown.value.code == "evidence_not_found"


async def test_drafts_are_limited_per_agent(amounts_grant):
    source = SyntheticSource(draft_limit=2)
    draft = DraftThesisArgs(
        ticker="AMD", title="Accelerators", thesis="Because of the data centre."
    )
    first = await source.answer("draft_thesis", draft, amounts_grant)
    assert str(first.facts[0].link).startswith(
        "https://connect.tradingmax.engramai.co/demo/inbox/drf_"
    )
    await source.answer("draft_thesis", draft, amounts_grant)
    with pytest.raises(ToolError) as full:
        await source.answer("draft_thesis", draft, amounts_grant)
    assert full.value.code == "draft_limit_reached"
    other = Grant(agent="other", agent_name="Other", scopes=["memory.draft"])
    assert (await source.answer("draft_thesis", draft, other)).facts


async def test_unknown_listings_and_oversized_sales_fail_clearly(amounts_grant):
    source = SyntheticSource()
    with pytest.raises(ToolError) as unknown:
        await source.answer(
            "pre_trade_check", PreTradeCheckArgs(ticker="TSLA", side="buy"), amounts_grant
        )
    assert unknown.value.code == "unknown_listing"
    with pytest.raises(ToolError) as too_big:
        await source.answer(
            "pre_trade_check",
            PreTradeCheckArgs(ticker="BE", side="sell", weight_change=0.5),
            amounts_grant,
        )
    assert too_big.value.code == "invalid_arguments"

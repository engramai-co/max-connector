from __future__ import annotations

import json
from datetime import UTC, date, datetime
from pathlib import Path

import pytest
from jsonschema import Draft202012Validator
from pydantic import ValidationError

from max_connector.contract import (
    PING,
    PONG,
    TOOLS,
    Call,
    Fact,
    FactPack,
    Hello,
    LocalizedText,
    MoneyValue,
    RatioValue,
)
from max_connector.export import documents

CONTRACT = Path(__file__).resolve().parents[2] / "contract"


def fact(fid: str, *values) -> Fact:
    return Fact(
        id=fid,
        text=LocalizedText(en="A synthetic statement."),
        values=list(values),
        as_of=datetime(2026, 11, 30, 21, tzinfo=UTC),
        source="Synthetic",
    )


RATIO = RatioValue(name="weight", unit="ratio", value=0.062)
MONEY = MoneyValue(name="value", unit="money", value=1234.5, currency="GBP")


def test_ratios_pack_rejects_money():
    with pytest.raises(ValidationError, match="private_value_under_ratios"):
        FactPack(tool="holding", disclosure="ratios", facts=[fact("ev_aaaa1", MONEY)])


def test_amounts_pack_accepts_money():
    pack = FactPack(tool="holding", disclosure="amounts", facts=[fact("ev_aaaa1", RATIO, MONEY)])
    assert pack.facts[0].private


def test_duplicate_fact_ids_are_rejected():
    with pytest.raises(ValidationError, match="duplicate_fact_id"):
        FactPack(
            tool="brief",
            disclosure="ratios",
            facts=[fact("ev_aaaa1", RATIO), fact("ev_aaaa1", RATIO)],
        )


def test_text_needs_a_language():
    with pytest.raises(ValidationError, match="text_required"):
        LocalizedText()


def test_date_and_datetime_keep_their_precision():
    timed = Fact.model_validate_json(
        fact("ev_aaaa1", RATIO).model_dump_json().replace("2026-11-30T21:00:00Z", "2026-11-30")
    )
    assert type(timed.as_of) is date
    assert type(fact("ev_aaaa2").as_of) is datetime


def test_non_finite_values_are_rejected():
    with pytest.raises(ValidationError):
        RatioValue(name="weight", unit="ratio", value=float("nan"))


def test_exported_schema_encodes_the_disclosure_rule():
    schema = documents()["facts.schema.json"]
    validator = Draft202012Validator(schema)
    good = FactPack(tool="holding", disclosure="ratios", facts=[fact("ev_aaaa1", RATIO)])
    assert not list(validator.iter_errors(json.loads(good.model_dump_json())))
    leaky = json.loads(good.model_dump_json())
    leaky["facts"][0]["values"].append(json.loads(MONEY.model_dump_json()))
    assert list(validator.iter_errors(leaky))
    leaky["disclosure"] = "amounts"
    assert not list(validator.iter_errors(leaky))


def test_tools_are_unique_and_only_drafting_writes():
    names = [tool.name for tool in TOOLS]
    assert len(names) == len(set(names)) == 10
    assert [tool.name for tool in TOOLS if not tool.read_only] == ["draft_thesis"]
    assert {tool.scope for tool in TOOLS if not tool.read_only} == {"memory.draft"}


def test_tool_list_matches_mcp_shape():
    listed = documents()["tools.json"]["tools"]
    for tool in listed:
        assert tool["inputSchema"]["type"] == "object"
        assert "$ref" not in json.dumps(tool["inputSchema"])
        assert set(tool["annotations"]) >= {"readOnlyHint", "destructiveHint", "openWorldHint"}


def test_link_messages():
    hello = Hello(app="trading-max/1.97.0", tools=["brief"])
    assert json.loads(hello.model_dump_json())["protocol"] == "max.link.v0"
    with pytest.raises(ValidationError):
        Hello(app="Trading Max 1.97", tools=["brief"])
    call = Call(
        id="c_abcdef",
        tool="holding",
        arguments={"ticker": "AMD"},
        grant={"agent": "a", "agent_name": "A", "scopes": ["portfolio.read"]},
        deadline_ms=5000,
    )
    assert call.grant.disclosure == "ratios"
    assert json.loads(PING) == {"type": "ping"}
    assert json.loads(PONG) == {"type": "pong"}


def test_committed_contract_is_current():
    from max_connector.export import export

    assert export(CONTRACT, check=True) == []

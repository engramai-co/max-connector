"""Property tests for the disclosure rule (#9).

Under ratios, no amount or quantity leaves the machine, whatever a source returns and
whatever an agent asks. The exported schema, which the gateway checks, agrees.
"""

from __future__ import annotations

import asyncio
import json
import re
from datetime import date
from pathlib import Path

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st
from jsonschema import Draft202012Validator

from max_connector.contract.facts import PRIVATE_UNITS, FactPack
from max_connector.contract.link import Call, Grant, Result
from max_connector.runtime import dispatch, filter_pack
from max_connector.sources.synthetic import HOLDINGS, SyntheticSource

CONTRACT = Path(__file__).resolve().parents[2] / "contract"
VALIDATOR = Draft202012Validator(json.loads((CONTRACT / "facts.schema.json").read_text()))
SOURCE = SyntheticSource()
EVERY_SCOPE = ["portfolio.read", "memory.read", "memory.draft"]


def call(tool: str, grant: Grant, arguments: dict[str, object]) -> Call:
    return Call(id="c_property", tool=tool, arguments=arguments, grant=grant, deadline_ms=5000)


def schema_errors(pack: FactPack | dict[str, object]) -> list[str]:
    data = json.loads(pack.model_dump_json()) if isinstance(pack, FactPack) else pack
    return [error.message for error in VALIDATOR.iter_errors(data)]


# Packs as any source might return them, private values included.

codes = st.from_regex(r"\A[a-z][a-z0-9_]{1,20}\Z")
finite = st.floats(min_value=-1e9, max_value=1e9, allow_nan=False, allow_infinity=False)
currencies = st.sampled_from(["GBP", "USD", "EUR"])
values = st.one_of(
    st.builds(lambda n, v: {"name": n, "unit": "ratio", "value": v}, codes, finite),
    st.builds(lambda n, v: {"name": n, "unit": "percentage_points", "value": v}, codes, finite),
    st.builds(lambda n, v: {"name": n, "unit": "count", "value": v}, codes, st.integers(0, 10**6)),
    st.builds(lambda n, v: {"name": n, "unit": "date", "value": v.isoformat()}, codes, st.dates()),
    st.builds(
        lambda n, v, c: {"name": n, "unit": "price", "value": v, "currency": c},
        codes,
        finite,
        currencies,
    ),
    st.builds(
        lambda n, v, c: {"name": n, "unit": "money", "value": v, "currency": c},
        codes,
        finite,
        currencies,
    ),
    st.builds(lambda n, v: {"name": n, "unit": "quantity", "value": v}, codes, finite),
)
facts = st.builds(
    lambda fact_id, text, fact_values: {
        "id": fact_id,
        "text": {"en": text},
        "values": fact_values,
        "as_of": "2026-11-30",
        "source": "Property test",
    },
    st.from_regex(r"\Aev_[0-9a-z]{4,12}\Z"),
    st.text(min_size=1, max_size=40),
    st.lists(values, max_size=4),
)
packs = st.lists(facts, max_size=8, unique_by=lambda fact: fact["id"]).map(
    lambda items: FactPack.model_validate(
        {"tool": "holding", "disclosure": "amounts", "facts": items}
    )
)


@settings(max_examples=300, deadline=None)
@given(packs)
def test_the_filter_leaves_nothing_private_under_ratios(pack: FactPack):
    filtered = filter_pack(pack, "ratios")
    assert filtered.disclosure == "ratios"
    assert [fact.id for fact in filtered.facts] == [
        fact.id for fact in pack.facts if not fact.private
    ]
    assert not any(value.unit in PRIVATE_UNITS for fact in filtered.facts for value in fact.values)
    assert not schema_errors(filtered)
    if any(fact.private for fact in pack.facts):
        relabelled = json.loads(pack.model_dump_json()) | {"disclosure": "ratios"}
        assert schema_errors(relabelled), "the schema must refuse private values under ratios"


# Every tool, with any arguments an agent might send, through the runtime.

TICKERS = [holding.ticker for holding in HOLDINGS] + ["TSLA", "AAPL", "LSE:VOD"]
tickers = st.sampled_from(TICKERS) | st.from_regex(r"\A[A-Z]{1,5}\Z")
dates = st.dates(min_value=date(2025, 1, 1), max_value=date(2026, 12, 31)).map(date.isoformat)
common = {
    "language": st.sampled_from(["en", "zh"]) | st.none(),
    "scope": st.sampled_from(["all", "invest", "isa"]),
}
ARGUMENTS = {
    "brief": st.fixed_dictionaries({}, optional={**common, "since": dates}),
    "holding": st.fixed_dictionaries({"ticker": tickers}, optional=common),
    "exposure": st.fixed_dictionaries(
        {},
        optional={
            **common,
            "by": st.sampled_from(["company", "sector", "country", "currency"]),
            "lookthrough": st.booleans(),
            "limit": st.integers(1, 50),
        },
    ),
    "performance": st.fixed_dictionaries(
        {},
        optional={
            **common,
            "range": st.sampled_from(["1D", "5D", "1M", "3M", "6M", "YTD", "1Y", "ALL"]),
            "benchmark": tickers | st.none(),
        },
    ),
    "events": st.fixed_dictionaries(
        {},
        optional={
            **common,
            "ticker": tickers | st.none(),
            "start": dates,
            "end": dates,
            "headlines": st.booleans(),
        },
    ),
    "pre_trade_check": st.fixed_dictionaries(
        {"ticker": tickers, "side": st.sampled_from(["buy", "sell"])},
        optional={**common, "weight_change": st.floats(0.001, 1.0) | st.none()},
    ),
    "theses": st.fixed_dictionaries(
        {},
        optional={
            "language": common["language"],
            "ticker": tickers | st.none(),
            "status": st.sampled_from(["active", "closed", "invalidated", "all"]),
        },
    ),
    "thesis_check": st.fixed_dictionaries(
        {"ticker": tickers}, optional={"language": common["language"]}
    ),
    "draft_thesis": st.fixed_dictionaries(
        {
            "ticker": tickers,
            "title": st.text(min_size=1, max_size=40),
            "thesis": st.text(min_size=1, max_size=200),
        }
    ),
    "verify": st.fixed_dictionaries({"id": st.from_regex(r"\Aev_[0-9a-z]{4,12}\Z")}),
}
ratio_grants = st.builds(
    lambda chosen: Grant(
        agent="agent_property", agent_name="Property agent", scopes=EVERY_SCOPE, disclosure=chosen
    ),
    # Choosing amounts without the amounts.read scope still gives ratios.
    st.sampled_from(["ratios", "amounts"]),
)


@settings(max_examples=400, deadline=None)
@given(tool=st.sampled_from(sorted(ARGUMENTS)), grant=ratio_grants, data=st.data())
def test_no_tool_returns_an_amount_under_ratios(tool: str, grant: Grant, data: st.DataObject):
    arguments = data.draw(ARGUMENTS[tool], label="arguments")
    reply = asyncio.run(dispatch(SOURCE, call(tool, grant, arguments)))
    if isinstance(reply, Result):
        assert reply.pack.disclosure == "ratios"
        assert not any(fact.private for fact in reply.pack.facts)
        assert not schema_errors(reply.pack)


def private_figures(pack: FactPack) -> set[str]:
    """How a removed amount or quantity could appear in a sentence."""
    figures: set[str] = set()
    for fact in pack.facts:
        for value in fact.values:
            if value.unit not in PRIVATE_UNITS or abs(value.value) < 100:
                continue
            number = abs(value.value)
            figures |= {f"{number:,.2f}", f"{number:,.0f}", f"{number:.2f}", f"{number:.0f}"}
    return figures


@pytest.mark.parametrize("ticker", [holding.ticker for holding in HOLDINGS])
async def test_ratio_statements_never_carry_a_removed_figure(ticker: str):
    ratios = Grant(agent="agent_property", agent_name="Property agent", scopes=EVERY_SCOPE)
    amounts = ratios.model_copy(
        update={"scopes": [*EVERY_SCOPE, "amounts.read"], "disclosure": "amounts"}
    )
    checked = 0
    for tool, arguments in (
        ("brief", {}),
        ("holding", {"ticker": ticker}),
        ("exposure", {}),
        ("performance", {}),
        ("pre_trade_check", {"ticker": ticker, "side": "buy", "weight_change": 0.01}),
        ("pre_trade_check", {"ticker": ticker, "side": "sell"}),
    ):
        full = await dispatch(SOURCE, call(tool, amounts, arguments))
        filtered = await dispatch(SOURCE, call(tool, ratios, arguments))
        if not isinstance(full, Result) or not isinstance(filtered, Result):
            continue
        text = " ".join(
            sentence
            for fact in filtered.pack.facts
            for sentence in (fact.text.en, fact.text.zh)
            if sentence is not None
        )
        for figure in private_figures(full.pack):
            checked += 1
            assert not re.search(rf"(?<![\d.,]){re.escape(figure)}(?![\d])", text), (tool, figure)
    assert checked, "the amounts packs should carry figures to look for"

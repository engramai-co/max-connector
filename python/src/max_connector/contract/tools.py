"""The ten agent tools: their arguments, scope and the description agents read."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from typing import Literal

from pydantic import Field

from .common import AccountScope, FactId, Language, Model, Scope, Ticker, ToolName


class _Args(Model):
    language: Language | None = Field(
        default=None,
        description="Limit statements to one language. Both are returned by default.",
    )


class _Scoped(_Args):
    scope: AccountScope = Field(
        default="all",
        description="Accounts to read: all, invest or isa (Stocks ISA).",
    )


class BriefArgs(_Scoped):
    since: date | None = Field(
        default=None,
        description="First day of the period to summarise. Defaults to the latest session.",
    )


class HoldingArgs(_Scoped):
    ticker: Ticker = Field(description="Ticker or exchange-qualified listing, such as AMD.")


class ExposureArgs(_Scoped):
    by: Literal["company", "sector", "country", "currency"] = "company"
    lookthrough: bool = Field(
        default=True,
        description="Count what funds hold as well as direct holdings.",
    )
    limit: int = Field(default=20, ge=1, le=50)


class PerformanceArgs(_Scoped):
    range: Literal["1D", "5D", "1M", "3M", "6M", "YTD", "1Y", "ALL"] = "1Y"
    benchmark: Ticker | None = Field(
        default=None,
        description="Benchmark listing to compare with. Defaults to the user's chosen benchmark.",
    )


class EventsArgs(_Scoped):
    ticker: Ticker | None = Field(default=None, description="One listing, or all holdings.")
    start: date | None = None
    end: date | None = None
    headlines: bool = Field(default=True, description="Include dated headlines as leads.")


class PreTradeCheckArgs(_Scoped):
    ticker: Ticker
    side: Literal["buy", "sell"]
    weight_change: float | None = Field(
        default=None,
        gt=0,
        le=1,
        description=(
            "Size of the trade as a fraction of invested assets, such as 0.01 for 1%. "
            "Never an amount of money."
        ),
    )


class ThesesArgs(_Args):
    ticker: Ticker | None = None
    status: Literal["active", "closed", "invalidated", "all"] = "active"


class ThesisCheckArgs(_Args):
    ticker: Ticker


class DraftThesisArgs(_Args):
    ticker: Ticker
    kind: Literal["thesis", "revision", "decision_note"] = "thesis"
    title: str = Field(min_length=1, max_length=120)
    thesis: str = Field(
        min_length=1,
        max_length=4000,
        description="The user's reasoning in their own words. Do not add advice.",
    )
    assumptions: list[str] = Field(default_factory=list, max_length=10)
    invalidation: list[str] = Field(
        default_factory=list,
        max_length=10,
        description="Conditions under which the user said they would change their mind.",
    )
    watch: list[str] = Field(default_factory=list, max_length=10)
    review: date | None = None
    evidence: list[FactId] = Field(default_factory=list, max_length=20)


class VerifyArgs(Model):
    id: FactId


@dataclass(frozen=True)
class ToolSpec:
    name: ToolName
    title: str
    description: str
    arguments: type[Model]
    scope: Scope
    read_only: bool = True


TOOLS: tuple[ToolSpec, ...] = (
    ToolSpec(
        "brief",
        "Portfolio brief",
        "What changed in the user's portfolio since a date: overall movement, the main "
        "contributors, unusual moves, upcoming events, theses that need attention and how "
        "fresh the data is. Use it for questions such as 'how is my portfolio doing'.",
        BriefArgs,
        "portfolio.read",
    ),
    ToolSpec(
        "holding",
        "Holding",
        "Facts about one security the user holds: its weight directly and through funds, "
        "returns, contribution, recent decisions, thesis status and next events. Call it "
        "before discussing a specific holding.",
        HoldingArgs,
        "portfolio.read",
    ),
    ToolSpec(
        "exposure",
        "Exposure",
        "The user's exposure by company, sector, country or currency, optionally counting "
        "what funds hold, with how much of the portfolio the figures cover.",
        ExposureArgs,
        "portfolio.read",
    ),
    ToolSpec(
        "performance",
        "Performance",
        "Return, drawdown and a benchmark comparison for a range and account scope.",
        PerformanceArgs,
        "portfolio.read",
    ),
    ToolSpec(
        "events",
        "Events",
        "Upcoming earnings, dividends and official releases for the user's holdings or one "
        "listing, and dated headlines. Headlines are leads, never the cause of a move.",
        EventsArgs,
        "portfolio.read",
    ),
    ToolSpec(
        "pre_trade_check",
        "Pre-trade check",
        "What a proposed purchase or sale would change: concentration, fund overlap, sector "
        "and country shift, the user's thesis and relevant habits, and events in the window. "
        "It reports facts only and never says whether to trade.",
        PreTradeCheckArgs,
        "portfolio.read",
    ),
    ToolSpec(
        "theses",
        "Theses",
        "The user's own investment theses, with status and review dates.",
        ThesesArgs,
        "memory.read",
    ),
    ToolSpec(
        "thesis_check",
        "Thesis check",
        "Checks each assumption and invalidation condition in the user's thesis for one "
        "holding against current evidence. Conditions the data cannot decide come back as "
        "needing the user's judgement.",
        ThesisCheckArgs,
        "memory.read",
    ),
    ToolSpec(
        "draft_thesis",
        "Draft a thesis",
        "Drafts a thesis, a revision or a decision note in the user's own words for their "
        "approval. Nothing takes effect until the user approves it on Max Connect.",
        DraftThesisArgs,
        "memory.draft",
        read_only=False,
    ),
    ToolSpec(
        "verify",
        "Verify a fact",
        "Returns the original fact behind a fact id and whether its data is still kept.",
        VerifyArgs,
        "portfolio.read",
    ),
)

TOOLS_BY_NAME: dict[str, ToolSpec] = {tool.name: tool for tool in TOOLS}

"""Names shared by every part of the contract."""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

FACTS_CONTRACT = "max.facts.v0"
LINK_PROTOCOL = "max.link.v0"

Disclosure = Literal["ratios", "amounts"]
Language = Literal["en", "zh"]
AccountScope = Literal["all", "invest", "isa"]
Scope = Literal["portfolio.read", "memory.read", "memory.draft", "amounts.read"]
ToolName = Literal[
    "brief",
    "holding",
    "exposure",
    "performance",
    "events",
    "pre_trade_check",
    "theses",
    "thesis_check",
    "draft_thesis",
    "verify",
]

FactId = Annotated[str, Field(pattern=r"^ev_[0-9a-z]{4,40}$")]
Code = Annotated[str, Field(pattern=r"^[a-z][a-z0-9_]{1,63}$")]
Ticker = Annotated[str, Field(min_length=1, max_length=32, pattern=r"^[A-Za-z0-9.:_-]+$")]
CurrencyCode = Annotated[str, Field(pattern=r"^[A-Z]{3}$")]
Finite = Annotated[float, Field(allow_inf_nan=False)]


class Model(BaseModel):
    """Contract models reject unknown fields and never change after validation."""

    model_config = ConfigDict(extra="forbid", frozen=True)

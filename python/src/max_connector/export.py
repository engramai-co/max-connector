"""Write the contract for the gateway: JSON Schemas, the MCP tool list, error messages and
one example pack per tool from the synthetic portfolio."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from pydantic import TypeAdapter

from .contract.common import FACTS_CONTRACT, LINK_PROTOCOL
from .contract.errors import ERRORS
from .contract.facts import FactPack
from .contract.link import (
    HEARTBEAT_SECONDS,
    MAX_MESSAGE_BYTES,
    PING,
    PONG,
    CloseCode,
    GatewayMessage,
    Grant,
    MachineMessage,
)
from .contract.tools import (
    TOOLS,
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
from .runtime import filter_pack
from .sources.synthetic import SyntheticSource

SCHEMA_DIALECT = "https://json-schema.org/draft/2020-12/schema"
SCOPE_META = "co.engramai/scope"


def _schema(schema: dict[str, Any], title: str) -> dict[str, Any]:
    body = {key: value for key, value in schema.items() if key != "title"}
    return {"$schema": SCHEMA_DIALECT, "title": title, **body}


def tool_list() -> list[dict[str, Any]]:
    """The tools as MCP `tools/list` returns them."""
    tools = []
    for spec in TOOLS:
        input_schema = spec.arguments.model_json_schema()
        input_schema.pop("title", None)
        tools.append(
            {
                "name": spec.name,
                "title": spec.title,
                "description": spec.description,
                "inputSchema": input_schema,
                "annotations": {
                    "title": spec.title,
                    "readOnlyHint": spec.read_only,
                    "destructiveHint": False,
                    "idempotentHint": spec.read_only,
                    "openWorldHint": False,
                },
                "_meta": {SCOPE_META: spec.scope},
            }
        )
    return tools


def examples() -> dict[str, FactPack]:
    """One pack per tool, as the public demo returns it at ratio precision."""
    source = SyntheticSource()
    grant = Grant(
        agent="demo",
        agent_name="Public demo",
        scopes=["portfolio.read", "memory.read", "memory.draft"],
    )
    calls = {
        "brief": BriefArgs(),
        "holding": HoldingArgs(ticker="AMD"),
        "exposure": ExposureArgs(by="sector", limit=5),
        "performance": PerformanceArgs(range="1Y"),
        "events": EventsArgs(ticker="AMD"),
        "pre_trade_check": PreTradeCheckArgs(ticker="AMD", side="buy", weight_change=0.01),
        "theses": ThesesArgs(status="all"),
        "thesis_check": ThesisCheckArgs(ticker="AMD"),
        "draft_thesis": DraftThesisArgs(
            ticker="AMD",
            title="Data-centre accelerators",
            thesis="Accelerator demand from cloud providers keeps growing.",
            invalidation=["Gross margin falls for two consecutive quarters"],
        ),
    }
    packs = {
        tool: filter_pack(getattr(source, f"_{tool}")(arguments, grant), "ratios")
        for tool, arguments in calls.items()
    }
    verify = VerifyArgs(id=packs["holding"].facts[0].id)
    packs["verify"] = filter_pack(source._verify(verify, grant), "ratios")
    return packs


def documents() -> dict[str, Any]:
    files: dict[str, Any] = {
        "facts.schema.json": _schema(FactPack.model_json_schema(), FACTS_CONTRACT),
        "link.machine.schema.json": _schema(
            TypeAdapter(MachineMessage).json_schema(), f"{LINK_PROTOCOL} machine messages"
        ),
        "link.gateway.schema.json": _schema(
            TypeAdapter(GatewayMessage).json_schema(), f"{LINK_PROTOCOL} gateway messages"
        ),
        "link.json": {
            "protocol": LINK_PROTOCOL,
            "contract": FACTS_CONTRACT,
            "ping": PING,
            "pong": PONG,
            "heartbeat_seconds": HEARTBEAT_SECONDS,
            "max_message_bytes": MAX_MESSAGE_BYTES,
            "close_codes": {code.name.lower(): code.value for code in CloseCode},
        },
        "tools.json": {"contract": FACTS_CONTRACT, "tools": tool_list()},
        "errors.json": {"errors": ERRORS},
    }
    for tool, pack in examples().items():
        files[f"examples/{tool}.json"] = pack.model_dump(mode="json", exclude_none=True)
    return files


def render(document: Any) -> str:
    return json.dumps(document, indent=2, ensure_ascii=False) + "\n"


def export(out: Path, *, check: bool = False) -> list[str]:
    """Write or check the contract files. Returns the names that were out of date."""
    expected = {name: render(document) for name, document in documents().items()}
    stale: list[str] = []
    for name, content in expected.items():
        path = out / name
        current = path.read_text(encoding="utf-8") if path.exists() else None
        if current != content:
            stale.append(name)
            if not check:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(content, encoding="utf-8")
    if out.exists():
        present = (path.relative_to(out).as_posix() for path in sorted(out.rglob("*.json")))
        stale.extend(name for name in present if name not in expected)
    return stale

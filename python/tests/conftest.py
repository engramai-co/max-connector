from __future__ import annotations

import pytest

from max_connector.contract.link import Grant

READ = ["portfolio.read", "memory.read"]


@pytest.fixture
def ratios_grant() -> Grant:
    return Grant(agent="agent_test", agent_name="Test agent", scopes=READ, disclosure="ratios")


@pytest.fixture
def amounts_grant() -> Grant:
    return Grant(
        agent="agent_test",
        agent_name="Test agent",
        scopes=[*READ, "memory.draft", "amounts.read"],
        disclosure="amounts",
    )

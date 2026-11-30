import { describe, expect, it } from "vitest";

import brief from "../../contract/examples/brief.json";
import draftThesis from "../../contract/examples/draft_thesis.json";
import events from "../../contract/examples/events.json";
import exposure from "../../contract/examples/exposure.json";
import holding from "../../contract/examples/holding.json";
import performance from "../../contract/examples/performance.json";
import preTradeCheck from "../../contract/examples/pre_trade_check.json";
import thesisCheck from "../../contract/examples/thesis_check.json";
import theses from "../../contract/examples/theses.json";
import verify from "../../contract/examples/verify.json";
import { acceptablePack, describe as describeError, TOOLS, type Grant } from "../src/contract";

const DEMO: Grant = {
  agent: "demo",
  agent_name: "Public demo",
  scopes: ["portfolio.read", "memory.read", "memory.draft"],
  disclosure: "ratios",
};

const EXAMPLES: Record<string, unknown> = {
  brief,
  holding,
  exposure,
  performance,
  events,
  pre_trade_check: preTradeCheck,
  theses,
  thesis_check: thesisCheck,
  draft_thesis: draftThesis,
  verify,
};

describe("contract", () => {
  it("lists the ten tools with their scopes", () => {
    expect(TOOLS.map((tool) => tool.name)).toEqual(Object.keys(EXAMPLES));
    for (const tool of TOOLS) {
      expect(tool.inputSchema.type).toBe("object");
      expect(tool._meta["co.engramai/scope"]).toMatch(/^(portfolio|memory)\./);
    }
  });

  it("accepts every example pack the Python runtime exported", () => {
    for (const [tool, pack] of Object.entries(EXAMPLES)) {
      expect(acceptablePack(pack, tool, DEMO), tool).toBe(true);
    }
  });

  it("rejects a pack that carries amounts at ratio precision", () => {
    const leaky = structuredClone(holding) as { facts: { values: unknown[] }[] };
    leaky.facts[0]?.values.push({ name: "value", unit: "money", value: 12_345.67, currency: "GBP" });
    expect(acceptablePack(leaky, "holding", DEMO)).toBe(false);
    expect(acceptablePack({ ...leaky, disclosure: "amounts" }, "holding", DEMO)).toBe(false);
    expect(
      acceptablePack({ ...leaky, disclosure: "amounts" }, "holding", {
        ...DEMO,
        scopes: [...DEMO.scopes, "amounts.read"],
        disclosure: "amounts",
      }),
    ).toBe(true);
  });

  it("rejects a pack for another tool", () => {
    expect(acceptablePack(holding, "brief", DEMO)).toBe(false);
  });

  it("fills error messages in both languages", () => {
    const message = describeError("machine_offline", { last_seen: "2026-11-30T21:00:00Z" });
    expect(message.en).toContain("2026-11-30T21:00:00Z");
    expect(message.zh).toContain("2026-11-30T21:00:00Z");
    expect(describeError("no_such_code").en).toBe(describeError("internal_error").en);
  });
});

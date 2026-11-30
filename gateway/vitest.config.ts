import { createHash } from "node:crypto";

import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const digest = (token: string) => createHash("sha256").update(token).digest("hex");

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          CALL_DEADLINE_MS: "400",
          MACHINE_TOKENS: JSON.stringify({
            [digest("machine-demo")]: "demo",
            [digest("machine-acct")]: "acct_test",
          }),
          DEV_AGENT_TOKENS: JSON.stringify({
            [digest("agent-ratios")]: {
              account: "acct_test",
              agent: "agent_ratios",
              agent_name: "Test agent",
              scopes: ["portfolio.read", "memory.read"],
              disclosure: "ratios",
            },
            [digest("agent-amounts")]: {
              account: "acct_test",
              agent: "agent_amounts",
              agent_name: "Trusted agent",
              scopes: ["portfolio.read", "memory.read", "memory.draft", "amounts.read"],
              disclosure: "amounts",
            },
          }),
        },
      },
    }),
  ],
});

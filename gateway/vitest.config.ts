import { createHash } from "node:crypto";
import path from "node:path";

import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const digest = (token: string) => createHash("sha256").update(token).digest("hex");

export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          PUBLIC_ORIGIN: "https://connect.test",
          PASSKEY_RP_ID: "connect.test",
          SESSION_SECRET: "test-session-secret-that-is-long-enough",
          CALL_DEADLINE_MS: "400",
          TEST_MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, "migrations")),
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
  test: { setupFiles: ["./test/setup.ts"] },
}));

import { env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import verifyExample from "../../contract/examples/verify.json";
import { LINK } from "../src/contract";
import { SoftwareAuthenticator } from "./authenticator";

const ORIGIN = "https://connect.test";
const REDIRECT = "https://agent.test/callback";

/** A browser's cookies for one origin. */
class Browser {
  private readonly cookies = new Map<string, string>();

  copy() {
    const browser = new Browser();
    for (const [name, value] of this.cookies) browser.cookies.set(name, value);
    return browser;
  }

  async fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.cookies.size > 0) {
      headers.set("Cookie", [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "));
    }
    if ((init.method ?? "GET") !== "GET" && !headers.has("Origin")) headers.set("Origin", ORIGIN);
    const response = await exports.default.fetch(`${ORIGIN}${path}`, { ...init, headers, redirect: "manual" });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair, ...attributes] = cookie.split(";");
      const [name, ...value] = (pair ?? "").split("=");
      if (!name) continue;
      const expired = attributes.some((attribute) => attribute.trim().toLowerCase() === "max-age=0");
      if (expired) this.cookies.delete(name.trim());
      else this.cookies.set(name.trim(), value.join("="));
    }
    return response;
  }

  async json(path: string, body: unknown = {}): Promise<Response> {
    return this.fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  async form(path: string, fields: Record<string, string>): Promise<Response> {
    return this.fetch(path, { method: "POST", body: new URLSearchParams(fields) });
  }

  has(name: string): boolean {
    return this.cookies.has(name);
  }
}

async function createAccount(browser = new Browser()) {
  const options = (await (await browser.json("/auth/register/options")).json()) as Parameters<
    SoftwareAuthenticator["register"]
  >[0];
  const authenticator = await SoftwareAuthenticator.create();
  const verified = await browser.json("/auth/register/verify", await authenticator.register(options, ORIGIN));
  expect(verified.status).toBe(200);
  expect(browser.has("__Host-max-session")).toBe(true);
  return { browser, authenticator };
}

async function signIn(browser: Browser, authenticator: SoftwareAuthenticator) {
  const options = (await (await browser.json("/auth/signin/options")).json()) as { challenge: string; rpId?: string };
  return browser.json("/auth/signin/verify", await authenticator.authenticate(options, ORIGIN));
}

async function form(path: string, fields: Record<string, string>) {
  return exports.default.fetch(`${ORIGIN}${path}`, { method: "POST", body: new URLSearchParams(fields) });
}

async function deviceCode(name = "Test Mac") {
  const response = await form("/device/code", { client_id: "max-connector", name, app: "max-connector/0.1.0" });
  expect(response.status).toBe(200);
  return (await response.json()) as {
    device_code: string;
    user_code: string;
    verification_uri_complete: string;
    interval: number;
  };
}

async function poll(deviceCodeValue: string) {
  // Tests poll faster than the interval allows, so forget the last poll first.
  await env.DB.prepare("UPDATE device_codes SET polled_at = NULL").run();
  const response = await form("/device/token", {
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    device_code: deviceCodeValue,
    client_id: "max-connector",
  });
  return { status: response.status, body: (await response.json()) as Record<string, string> };
}

async function linkMachine(browser: Browser) {
  const code = await deviceCode();
  expect((await browser.json("/device/approve", { code: code.user_code, decision: "approve" })).status).toBe(200);
  const token = await poll(code.device_code);
  expect(token.status).toBe(200);
  return token.body;
}

async function openLink(credential: string) {
  const response = await exports.default.fetch(`${ORIGIN}/link`, {
    headers: { Upgrade: "websocket", Authorization: `Bearer ${credential}` },
  });
  const socket = response.webSocket;
  if (!socket) return { status: response.status, socket: null, closed: Promise.resolve({ code: 0 }) };
  socket.accept();
  const closed = new Promise<{ code: number }>((resolve) =>
    socket.addEventListener("close", (event: CloseEvent) => resolve({ code: event.code })),
  );
  const welcome = new Promise<string>((resolve) =>
    socket.addEventListener("message", (event: MessageEvent) => resolve(String(event.data)), { once: true }),
  );
  socket.send(
    JSON.stringify({ type: "hello", protocol: LINK.protocol, contract: LINK.contract, app: "test/1", tools: [], concurrency: 1 }),
  );
  return { status: response.status, socket, closed, welcome };
}

describe("passkeys", () => {
  it("requires user verification for both account creation and sign-in", async () => {
    const browser = new Browser();
    const registration = await (await browser.json("/auth/register/options")).json<Parameters<SoftwareAuthenticator["register"]>[0]>();
    expect(registration).toMatchObject({ authenticatorSelection: { userVerification: "required" } });
    const authenticator = await SoftwareAuthenticator.create();
    authenticator.userVerified = false;
    const unverified = await authenticator.register(registration, ORIGIN);
    expect((await browser.json("/auth/register/verify", unverified)).status).toBe(400);
    expect(browser.has("__Host-max-session")).toBe(false);
    const owner = await createAccount();
    const options = await (await browser.json("/auth/signin/options")).json<{ challenge: string }>();
    expect(options).toMatchObject({ userVerification: "required" });
    owner.authenticator.userVerified = false;
    const assertion = await owner.authenticator.authenticate(options, ORIGIN);
    expect((await browser.json("/auth/signin/verify", assertion)).status).toBe(400);
    expect(browser.has("__Host-max-session")).toBe(false);
  });

  it("consumes a registration challenge even if the signed cookie is replayed with another key", async () => {
    const browser = new Browser();
    const registration = await (await browser.json("/auth/register/options")).json<Parameters<SoftwareAuthenticator["register"]>[0]>();
    const replay = browser.copy();
    const register = async (client: Browser) => {
      const key = await SoftwareAuthenticator.create();
      return client.json("/auth/register/verify", await key.register(registration, ORIGIN));
    };
    expect((await register(browser)).status).toBe(200);
    expect((await register(replay)).status).toBe(400);
    expect(replay.has("__Host-max-session")).toBe(false);
  });

  it("accepts a counterless passkey only once per challenge even with concurrent requests", async () => {
    const { authenticator } = await createAccount();
    authenticator.countSignatures = false;
    const browser = new Browser();
    const options = await (await browser.json("/auth/signin/options")).json<{ challenge: string }>();
    const assertion = await authenticator.authenticate(options, ORIGIN);
    const responses = await Promise.all([browser, browser.copy()].map((client) => client.json("/auth/signin/verify", assertion)));
    expect(responses.map((response) => response.status).sort()).toEqual([200, 400]);
    expect((await signIn(new Browser(), authenticator)).status).toBe(200);
  });

  it("creates an account, signs out and signs in again", async () => {
    const { browser, authenticator } = await createAccount();
    const home = await browser.fetch("/");
    expect(await home.text()).toContain("Connected agents");

    expect((await browser.form("/account/signout", {})).status).toBe(303);
    expect(browser.has("__Host-max-session")).toBe(false);
    expect(await (await browser.fetch("/")).text()).toContain("Create an account");

    const signedIn = await signIn(browser, authenticator);
    expect(signedIn.status).toBe(200);
    expect(await (await browser.fetch("/")).text()).toContain("Connected agents");
  });

  it("rejects a passkey it does not know and requests from other sites", async () => {
    const browser = new Browser();
    const stranger = await SoftwareAuthenticator.create();
    const response = await signIn(browser, stranger);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "unknown_passkey" });

    const crossSite = await browser.fetch("/auth/signin/options", {
      method: "POST",
      headers: { Origin: "https://evil.test" },
    });
    expect(crossSite.status).toBe(403);
  });

  it("serves pages in Chinese when the browser prefers it", async () => {
    const response = await exports.default.fetch(`${ORIGIN}/`, { headers: { "Accept-Language": "zh-CN,zh;q=0.9" } });
    expect(await response.text()).toContain("使用通行密钥登录");
    expect(response.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
  });
});

describe("home language", () => {
  it.each([
    ["lang=en", "zh-CN", "Sign in with a passkey"],
    ["lang=zh", "en-US", "使用通行密钥登录"],
    ["lang=fr", "zh-CN", "使用通行密钥登录"],
    ["lang=zh&lang=en", "en-US", "Sign in with a passkey"],
  ])("chooses the sign-in language for %s", async (query, browserLanguage, label) => {
    const response = await new Browser().fetch(`/?${query}`, { headers: { "Accept-Language": browserLanguage } });
    expect(await response.text()).toContain(label);
    expect(response.headers.has("Set-Cookie")).toBe(false);
  });

  it("keeps only the explicit language through sign-in, account actions and sign-out", async () => {
    const { authenticator } = await createAccount();
    const browser = new Browser();
    const path = "/?lang=zh&extra=discard";
    const headers = { "Accept-Language": "en-US" };
    expect(await (await browser.fetch(path, { headers })).text()).toContain("使用通行密钥登录");
    expect((await signIn(browser, authenticator)).status).toBe(200);
    const machine = await linkMachine(browser);
    await connectAgent(browser, { precision: "amounts" });
    const home = await (await browser.fetch(path, { headers })).text();
    expect(home).toContain('<html lang="zh-Hans">');
    expect(home).toContain("已连接的 AI");
    for (const action of ["precision", "disconnect", "unlink", "signout"]) {
      expect(home).toContain(`action="/account/${action}?lang=zh"`);
    }
    const unlink = await browser.form("/account/unlink?lang=zh", { id: machine.machine_id as string });
    expect(unlink.headers.get("Location")).toBe("/?lang=zh");
    const signout = await browser.form("/account/signout?lang=zh&extra=discard", {});
    expect(signout.status).toBe(303);
    expect(signout.headers.get("Location")).toBe("/?lang=zh");
    expect(await (await browser.fetch("/?lang=zh", { headers })).text()).toContain("使用通行密钥登录");
    expect(await (await browser.fetch("/", { headers })).text()).toContain("Sign in with a passkey");
  });

  it("drops invalid redirect parameters and leaves device pages on the browser language", async () => {
    const browser = new Browser();
    const response = await browser.form("/account/signout?lang=zh%26next%3Dother", {});
    expect(response.headers.get("Location")).toBe("/");
    const device = await browser.fetch("/device?lang=zh", { headers: { "Accept-Language": "en" } });
    expect(await device.text()).toContain('<html lang="en">');
  });
});

describe("device authorization", () => {
  it("links Trading Max once the signed-in user confirms the code", async () => {
    const code = await deviceCode();
    expect(code.user_code).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
    expect(code.verification_uri_complete).toBe(`${ORIGIN}/device?code=${code.user_code}`);
    expect((await poll(code.device_code)).body.error).toBe("authorization_pending");

    const signedOut = await (await exports.default.fetch(code.verification_uri_complete)).text();
    expect(signedOut).toContain(code.user_code);
    expect(signedOut).toContain('data-steps="signin approve"');
    expect(signedOut).toContain('data-steps="register approve"');

    const { browser } = await createAccount();
    const page = await (await browser.fetch(`/device?code=${code.user_code.toLowerCase().replace("-", " ")}`)).text();
    expect(page).toContain('data-steps="approve"');
    expect(page).toContain("Test Mac");

    expect((await browser.json("/device/approve", { code: code.user_code, decision: "approve" })).status).toBe(200);
    const token = await poll(code.device_code);
    expect(token.status).toBe(200);
    expect(token.body.access_token).toMatch(/^mc_/);
    expect(token.body.link_uri).toBe("wss://connect.test/link");
    expect((await poll(code.device_code)).body.error).toBe("invalid_grant");
    expect(await (await browser.fetch(`/device?code=${code.user_code}`)).text()).toContain("Linked.");

    const link = await openLink(token.body.access_token as string);
    expect(link.status).toBe(101);
    expect(JSON.parse(await link.welcome!)).toMatchObject({ type: "welcome" });
    expect(await (await browser.fetch("/")).text()).toContain("Test Mac");
  });

  it("asks a client that polls too fast to slow down", async () => {
    const code = await deviceCode();
    await poll(code.device_code);
    const again = await form("/device/token", {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: code.device_code,
      client_id: "max-connector",
    });
    expect(await again.json()).toEqual({ error: "slow_down" });
  });

  it("reports a denied code and rejects unknown clients", async () => {
    const code = await deviceCode();
    const { browser } = await createAccount();
    expect((await browser.json("/device/approve", { code: code.user_code, decision: "deny" })).status).toBe(200);
    expect((await poll(code.device_code)).body.error).toBe("access_denied");
    expect((await browser.json("/device/approve", { code: code.user_code, decision: "approve" })).status).toBe(409);

    const unknown = await form("/device/code", { client_id: "someone-else" });
    expect(unknown.status).toBe(401);
  });

  it("requires confirmation of the existing machine after sign-in before revoking its credential", async () => {
    const { browser, authenticator } = await createAccount();
    const first = await linkMachine(browser);
    const firstLink = await openLink(first.access_token as string);
    expect(firstLink.status).toBe(101);
    await firstLink.welcome;

    const code = await deviceCode("New Mac");
    const other = new Browser();
    expect((await signIn(other, authenticator)).status).toBe(200);
    const approve = (replace?: string) => other.json("/device/approve", { code: code.user_code, decision: "approve", replace });
    const blocked = await approve();
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toEqual({ error: "confirm_replacement" });
    expect((await approve("mch_stale")).status).toBe(409);
    expect((await poll(code.device_code)).body.error).toBe("authorization_pending");
    const page = await (await other.fetch(`/device?code=${code.user_code}`)).text();
    expect(page).toContain("This replaces Test Mac");
    expect(page).toContain("Replace linked machine");
    expect(page).toContain(`data-replace="${first.machine_id}"`);
    expect((await approve(first.machine_id)).status).toBe(200);
    const second = (await poll(code.device_code)).body;
    expect((await firstLink.closed).code).toBe(LINK.close_codes.credential_revoked);
    expect((await openLink(first.access_token as string)).status).toBe(401);
    expect((await openLink(second.access_token as string)).status).toBe(101);
  });

  it("does not let an earlier approval replace a machine linked before polling", async () => {
    const { browser } = await createAccount();
    const stale = await deviceCode();
    expect((await browser.json("/device/approve", { code: stale.user_code, decision: "approve" })).status).toBe(200);
    const current = await linkMachine(browser);
    expect((await poll(stale.device_code)).body.error).toBe("invalid_grant");
    expect((await openLink(current.access_token as string)).status).toBe(101);
  });

  it("unlinks from Trading Max and from the website", async () => {
    const { browser } = await createAccount();
    const machine = await linkMachine(browser);
    const live = await openLink(machine.access_token as string);
    await live.welcome;
    const unlinked = await exports.default.fetch(`${ORIGIN}/machine/unlink`, {
      method: "POST",
      headers: { Authorization: `Bearer ${machine.access_token}` },
    });
    expect(unlinked.status).toBe(204);
    expect((await live.closed).code).toBe(LINK.close_codes.credential_revoked);
    expect((await openLink(machine.access_token as string)).status).toBe(401);

    const again = await linkMachine(browser);
    const home = await (await browser.fetch("/")).text();
    const id = /action="\/account\/unlink"><input type="hidden" name="id" value="([^"]+)"/.exec(home)?.[1];
    expect(id).toBe(again.machine_id);
    expect((await browser.form("/account/unlink", { id: id as string })).status).toBe(303);
    expect((await openLink(again.access_token as string)).status).toBe(401);
  });
});

async function registerClient(name = "Test Agent") {
  const response = await exports.default.fetch(`${ORIGIN}/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { client_id: string }).client_id;
}

async function pkce() {
  const verifier = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const challenge = btoa(String.fromCharCode(...digest)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  return { verifier, challenge };
}

function authorizeUrl(clientId: string, challenge: string, scope?: string) {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "state-123",
    resource: `${ORIGIN}/mcp`,
    ...(scope ? { scope } : {}),
  });
  return `/authorize?${query}`;
}

async function startConsent(browser: Browser, scope?: string, name?: string) {
  const clientId = await registerClient(name);
  const { verifier, challenge } = await pkce();
  const consent = await browser.fetch(authorizeUrl(clientId, challenge, scope));
  expect(consent.status).toBe(200);
  const html = await consent.text();
  const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1];
  if (!handle) throw new Error("Missing consent handle");
  return { handle, html, clientId, verifier };
}

async function connectAgent(
  browser: Browser,
  choices: Record<string, string> = {},
  options: { name?: string; requestScope?: string; tokenScope?: string } = {},
) {
  const { handle, html, clientId, verifier } = await startConsent(browser, options.requestScope, options.name);
  const approved = await browser.form("/authorize", {
    handle,
    decision: "approve",
    ...choices,
  });
  expect(approved.status).toBe(302);
  const redirect = new URL(approved.headers.get("Location") as string);
  expect(redirect.origin + redirect.pathname).toBe(REDIRECT);
  expect(redirect.searchParams.get("state")).toBe("state-123");
  const token = await exports.default.fetch(`${ORIGIN}/token`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: redirect.searchParams.get("code") as string,
      redirect_uri: REDIRECT,
      client_id: clientId,
      code_verifier: verifier,
      ...(options.tokenScope ? { scope: options.tokenScope } : {}),
    }),
  });
  expect(token.status).toBe(200);
  const tokens = (await token.json()) as { access_token: string; refresh_token: string; scope: string };
  return { clientId, html, ...tokens };
}

async function mcp(token: string, method: string, params: unknown = {}) {
  return exports.default.fetch(`${ORIGIN}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

async function listedTools(token: string) {
  const response = await mcp(token, "tools/list");
  expect(response.status).toBe(200);
  const body = await response.json<{ result: { tools: { name: string }[] } }>();
  return body.result.tools.map((tool) => tool.name);
}

async function toolCall(token: string, name: string) {
  const response = await mcp(token, "tools/call", { name, arguments: {} });
  expect(response.status).toBe(200);
  const body = await response.json<{ result: { structuredContent: { disclosure?: string; error?: { code: string } } } }>();
  return body.result.structuredContent;
}

async function machineAgents(token: string, method = "GET") {
  return exports.default.fetch(`${ORIGIN}/machine/agents`, {
    method,
    headers: { Authorization: `Bearer ${token}` },
  });
}

describe("machine agents", () => {
  it("accepts only the active machine bearer and exposes just its active agents' names and precision", async () => {
    const { browser } = await createAccount();
    const machine = await linkMachine(browser);
    const credential = machine.access_token as string;
    const owner = await createAccount();
    await connectAgent(owner.browser, {}, { name: "Other account" });
    const empty = await machineAgents(credential);
    expect(empty.status).toBe(200);
    expect(empty.headers.get("Cache-Control")).toBe("no-store");
    expect(await empty.json()).toEqual({ agents: [] });
    const agent = await connectAgent(browser, {}, { name: "Reader" });
    await connectAgent(browser, { precision: "amounts" }, { name: "Detailed" });
    const response = await machineAgents(credential);
    expect(await response.json()).toEqual({
      agents: [{ name: "Detailed", disclosure: "amounts" }, { name: "Reader", disclosure: "ratios" }],
    });
    expect((await browser.fetch("/machine/agents")).status).toBe(401);
    for (const invalid of [agent.access_token, "agent-ratios", "machine-demo", "mc_invalid"]) {
      expect((await machineAgents(invalid)).status).toBe(401);
    }
    expect((await machineAgents(credential, "POST")).status).toBe(405);
    const record = await env.DB.prepare("SELECT id FROM agents WHERE client_id = ?").bind(agent.clientId).first<{ id: string }>();
    await browser.form("/account/disconnect", { id: record!.id });
    expect(await (await machineAgents(credential)).json()).toEqual({ agents: [{ name: "Detailed", disclosure: "amounts" }] });
    await browser.form("/account/unlink", { id: machine.machine_id as string });
    expect((await machineAgents(credential)).status).toBe(401);
  });

  it.each([true, false])("isolates every old agent after relink (explicit unlink %s)", async (unlink) => {
    const { browser } = await createAccount();
    const original = await linkMachine(browser);
    const reader = await connectAgent(browser);
    const writer = await connectAgent(browser, { read: "both", precision: "amounts", draft: "yes" });
    const other = await createAccount();
    const separate = await connectAgent(other.browser);
    const pending = await startConsent(browser);
    if (unlink) await browser.form("/account/unlink", { id: original.machine_id as string });
    const code = await deviceCode("New Mac");
    const decision = await browser.json("/device/approve", {
      code: code.user_code, decision: "approve", replace: unlink ? undefined : original.machine_id,
    });
    expect(decision.status).toBe(200);
    const replacement = await poll(code.device_code);
    expect(replacement.status).toBe(200);
    const credential = replacement.body.access_token as string;
    const calls = await serveMachine(credential);
    expect((await machineAgents(original.access_token as string)).status).toBe(401);
    expect((await browser.form("/authorize", { handle: pending.handle, decision: "approve" })).status).toBe(409);
    for (const agent of [reader, writer]) {
      expect((await mcp(agent.access_token, "tools/list")).status).toBe(401);
      expect((await mcp(agent.access_token, "tools/call", { name: "brief", arguments: {} })).status).toBe(401);
      const refresh = await form("/token", {
        grant_type: "refresh_token",
        client_id: agent.clientId,
        refresh_token: agent.refresh_token,
      });
      expect(refresh.status).toBe(400);
      expect(await refresh.json()).toMatchObject({ error: "invalid_grant" });
    }
    expect(await (await machineAgents(credential)).json()).toEqual({ agents: [] });
    expect((await mcp(separate.access_token, "tools/list")).status).toBe(200);
    expect(calls).toHaveLength(0);
    const fresh = await connectAgent(browser);
    expect((await toolCall(fresh.access_token, "brief")).disclosure).toBe("ratios");
    expect(calls).toHaveLength(1);
  });
});

describe("agents", () => {
  it("publishes OAuth metadata for the MCP endpoint", async () => {
    const challenge = await exports.default.fetch(`${ORIGIN}/mcp`, { method: "POST" });
    expect(challenge.status).toBe(401);
    expect(challenge.headers.get("WWW-Authenticate")).toContain("/.well-known/oauth-protected-resource/mcp");

    const resource = (await (
      await exports.default.fetch(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`)
    ).json()) as { resource: string; authorization_servers: string[] };
    expect(resource.resource).toBe(`${ORIGIN}/mcp`);

    const server = (await (
      await exports.default.fetch(`${ORIGIN}/.well-known/oauth-authorization-server`)
    ).json()) as Record<string, unknown>;
    expect(server.authorization_endpoint).toBe(`${ORIGIN}/authorize`);
    expect(server.registration_endpoint).toBe(`${ORIGIN}/register`);
    expect(server.scopes_supported).toEqual(["portfolio.read", "memory.read", "memory.draft", "amounts.read"]);
  });

  it("asks a signed-out user to sign in before consent", async () => {
    const clientId = await registerClient();
    const { challenge } = await pkce();
    const page = await (await exports.default.fetch(`${ORIGIN}${authorizeUrl(clientId, challenge)}`)).text();
    expect(page).toContain("Allow Test Agent to read your Trading Max?");
    expect(page).toContain('data-steps="signin"');
    expect(page).not.toContain('name="handle"');
  });

  it("connects an agent with the access the user chose, then disconnects it", async () => {
    const { browser } = await createAccount();
    const agent = await connectAgent(browser, { read: "portfolio", draft: "" });
    expect(agent.html).toContain("Ratios only (recommended)");
    expect(agent.html).toContain("Trading Max is not linked yet");
    expect(agent.scope.split(" ").sort()).toEqual(["portfolio.read"]);

    const listed = (await (await mcp(agent.access_token, "tools/list")).json()) as {
      result: { tools: { name: string }[] };
    };
    const names = listed.result.tools.map((tool) => tool.name);
    expect(names).toContain("holding");
    expect(names).not.toContain("theses");
    expect(names).not.toContain("draft_thesis");

    const call = (await (await mcp(agent.access_token, "tools/call", { name: "brief", arguments: {} })).json()) as {
      result: { isError: boolean; structuredContent: { error: { code: string } } };
    };
    expect(call.result.isError).toBe(true);
    expect(call.result.structuredContent.error.code).toBe("machine_not_linked");

    const home = await (await browser.fetch("/")).text();
    expect(home).toContain("Test Agent");
    expect(home).toContain("Portfolio · Ratios");
    expect(home).toContain("brief");
    const id = /action="\/account\/disconnect"><input type="hidden" name="id" value="([^"]+)"/.exec(home)?.[1];
    expect(id).toMatch(/^agt_/);

    expect((await browser.form("/account/disconnect", { id: id as string })).status).toBe(303);
    const after = await mcp(agent.access_token, "tools/list");
    expect(after.status).toBe(401);
    expect(after.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
  });

  it.each([undefined, "portfolio.read"])("defaults a request for %s to portfolio ratios on the wire", async (requestScope) => {
    const { browser } = await createAccount();
    const machine = await linkMachine(browser);
    const calls = await serveMachine(machine.access_token as string);
    const agent = await connectAgent(browser, {}, { requestScope });
    expect(agent.html).toContain('name="read" value="portfolio" checked');
    expect(agent.html).toContain('name="precision" value="ratios" checked');
    expect(agent.html).not.toContain('name="draft" value="yes" checked');
    if (requestScope) {
      expect(agent.html).not.toContain('name="draft"');
      expect(agent.html).not.toContain('value="amounts"');
      expect(agent.html).not.toContain('value="memory"');
    }
    expect(agent.scope).toBe("portfolio.read");
    expect(await listedTools(agent.access_token)).toEqual(["brief", "holding", "exposure", "performance", "events", "pre_trade_check", "verify"]);
    expect((await toolCall(agent.access_token, "brief")).disclosure).toBe("ratios");
    expect((await toolCall(agent.access_token, "draft_thesis")).error?.code).toBe("scope_denied");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.grant).toMatchObject({ scopes: ["portfolio.read"], disclosure: "ratios" });
  });

  it("offers only requested memory reads and never opts into writing", async () => {
    const { browser } = await createAccount();
    const agent = await connectAgent(browser, { read: "memory" }, { requestScope: "memory.read memory.draft" });
    expect(agent.html).toContain('name="read" value="memory" checked');
    expect(agent.html).not.toContain('value="portfolio"');
    expect(agent.html).not.toContain('name="precision"');
    expect(agent.html).toContain('name="draft" value="yes">');
    expect(agent.scope).toBe("memory.read");
    expect(await listedTools(agent.access_token)).toEqual(["theses", "thesis_check"]);
  });

  it("rejects invalid requested scopes, duplicate parameters and malformed PKCE before consent", async () => {
    const { browser } = await createAccount();
    const clientId = await registerClient();
    const { challenge } = await pkce();
    for (const scope of ["portfolio.read unknown", "memory.draft", "memory.read amounts.read", "portfolio.read portfolio.read"]) {
      const response = await browser.fetch(authorizeUrl(clientId, challenge, scope));
      expect(response.status).toBe(302);
      expect(new URL(response.headers.get("Location")!).searchParams.get("error")).toBe("invalid_scope");
    }
    const duplicate = await browser.fetch(authorizeUrl(clientId, challenge, "portfolio.read") + "&scope=memory.read");
    expect(duplicate.status).toBe(400);
    const invalid = await browser.fetch(authorizeUrl(clientId, "short"));
    expect(new URL(invalid.headers.get("Location")!).searchParams.get("error")).toBe("invalid_request");
  });

  it("refuses forged consent beyond the requested scopes and invalid form choices", async () => {
    const { browser } = await createAccount();
    const invalid: Record<string, string>[] = [
      { read: "both" }, { draft: "yes" }, { precision: "amounts" }, { read: "invalid" }, { precision: "invalid" },
    ];
    for (const choices of invalid) {
      const { handle } = await startConsent(browser, "portfolio.read");
      const response = await browser.form("/authorize", { handle, decision: "approve", ...choices });
      expect(response.status).toBe(400);
    }
    expect(await (await browser.fetch("/")).text()).not.toContain('action="/account/disconnect"');
  });

  it("rejects a consent started under a different signed-in account", async () => {
    const { browser } = await createAccount();
    const { handle } = await startConsent(browser);
    await browser.form("/account/signout", {});
    await createAccount(browser);
    expect((await browser.form("/authorize", { handle, decision: "approve" })).status).toBe(400);
  });

  it("grants amounts and drafts only when the user chooses them", async () => {
    const { browser } = await createAccount();
    const agent = await connectAgent(browser, { read: "both", precision: "amounts", draft: "yes" });
    expect(agent.scope.split(" ").sort()).toEqual(["amounts.read", "memory.draft", "memory.read", "portfolio.read"]);
    const home = await (await browser.fetch("/")).text();
    expect(home).toContain("Portfolio · Memory · Drafts · Amounts");
  });

  it("removes preselected drafting from legacy grants without removing approved reads", async () => {
    const { browser } = await createAccount();
    const agent = await connectAgent(browser, { read: "both", draft: "yes", precision: "amounts" });
    expect(await listedTools(agent.access_token)).toContain("draft_thesis");
    const migration = env.TEST_MIGRATIONS.find(({ name }) => name === "0003_draft_consent.sql")!;
    await env.DB.batch(migration.queries.map((query) => env.DB.prepare(query)));
    expect(await listedTools(agent.access_token)).not.toContain("draft_thesis");
    expect((await toolCall(agent.access_token, "draft_thesis")).error?.code).toBe("scope_denied");
    const refresh = await form("/token", {
      grant_type: "refresh_token",
      client_id: agent.clientId,
      refresh_token: agent.refresh_token,
    });
    expect(await refresh.json()).toMatchObject({ scope: "portfolio.read memory.read amounts.read" });
  });

  it("fails closed for malformed scope data", async () => {
    const { browser } = await createAccount();
    const agent = await connectAgent(browser, { read: "both", draft: "yes" });
    for (const scopes of ['"portfolio.read memory.draft"', '["portfolio.read","unexpected"]', 'not-json']) {
      await env.DB.prepare("UPDATE agents SET scopes = ? WHERE client_id = ?").bind(scopes, agent.clientId).run();
      expect(await listedTools(agent.access_token)).toEqual([]);
      expect((await toolCall(agent.access_token, "draft_thesis")).error?.code).toBe("scope_denied");
    }
  });

  it("tells the agent whether Trading Max is linked", async () => {
    const { browser } = await createAccount();
    const agent = await connectAgent(browser);
    const outcome = async () => {
      const body = (await (await mcp(agent.access_token, "tools/call", { name: "brief", arguments: {} })).json()) as {
        result: { structuredContent: { error?: { code: string } } };
      };
      return body.result.structuredContent.error?.code;
    };
    expect(await outcome()).toBe("machine_not_linked");
    const machine = await linkMachine(browser);
    expect(await outcome()).toBe("machine_offline");
    await exports.default.fetch(`${ORIGIN}/machine/unlink`, {
      method: "POST",
      headers: { Authorization: `Bearer ${machine.access_token}` },
    });
    expect(await outcome()).toBe("machine_not_linked");
  });

  it("returns access_denied to the agent when the user declines", async () => {
    const { browser } = await createAccount();
    const clientId = await registerClient();
    const { challenge } = await pkce();
    const html = await (await browser.fetch(authorizeUrl(clientId, challenge))).text();
    const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1] as string;
    const denied = await browser.form("/authorize", { handle, decision: "deny" });
    expect(denied.status).toBe(302);
    expect(new URL(denied.headers.get("Location") as string).searchParams.get("error")).toBe("access_denied");
  });

  it("escapes the name an agent registered with", async () => {
    const { browser } = await createAccount();
    const clientId = await registerClient('<img src=x onerror="alert(1)">');
    const { challenge } = await pkce();
    const html = await (await browser.fetch(authorizeUrl(clientId, challenge))).text();
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&#60;img src=x");
  });

  it("rejects consent posted from another site", async () => {
    const { browser } = await createAccount();
    const response = await browser.fetch("/authorize", {
      method: "POST",
      headers: { Origin: "https://evil.test" },
      body: new URLSearchParams({ handle: "x", decision: "approve" }),
    });
    expect(response.status).toBe(403);
  });
});

interface MachineCall {
  id: string;
  type: string;
  tool: string;
  grant: { agent: string; disclosure: string; scopes: string[] };
}

/** Link a machine that answers every call with a copy of the verify example. */
async function serveMachine(credential: string) {
  const link = await openLink(credential);
  await link.welcome;
  const calls: MachineCall[] = [];
  link.socket?.addEventListener("message", (event: MessageEvent) => {
    const call = JSON.parse(String(event.data)) as MachineCall;
    if (call.type !== "call") return;
    calls.push(call);
    const pack = { ...structuredClone(verifyExample), tool: call.tool, disclosure: call.grant.disclosure };
    link.socket?.send(JSON.stringify({ type: "result", id: call.id, pack }));
  });
  return calls;
}

describe("the owner's pages", () => {
  it("uses narrowed scopes from both code exchange and refresh for lists, calls and disclosure", async () => {
    const { browser } = await createAccount();
    const machine = await linkMachine(browser);
    const calls = await serveMachine(machine.access_token as string);
    const agent = await connectAgent(
      browser,
      { read: "both", draft: "yes", precision: "amounts" },
      { requestScope: "portfolio.read memory.read memory.draft amounts.read", tokenScope: "portfolio.read" },
    );
    expect(agent.scope).toBe("portfolio.read");
    expect(await listedTools(agent.access_token)).not.toContain("theses");
    expect((await toolCall(agent.access_token, "draft_thesis")).error?.code).toBe("scope_denied");
    expect((await toolCall(agent.access_token, "brief")).disclosure).toBe("ratios");
    expect(calls[0]?.grant).toMatchObject({ scopes: ["portfolio.read"], disclosure: "ratios" });
    const refresh = await form("/token", {
      grant_type: "refresh_token",
      client_id: agent.clientId,
      refresh_token: agent.refresh_token,
      scope: "memory.read",
    });
    expect(refresh.status).toBe(200);
    const refreshed = await refresh.json<{ access_token: string; scope: string }>();
    expect(refreshed.scope).toBe("memory.read");
    expect(await listedTools(refreshed.access_token)).toEqual(["theses", "thesis_check"]);
    expect((await toolCall(refreshed.access_token, "brief")).error?.code).toBe("scope_denied");
    expect((await toolCall(refreshed.access_token, "theses")).disclosure).toBe("ratios");
    expect(calls).toHaveLength(2);
    expect(calls[1]?.grant).toMatchObject({ scopes: ["memory.read"], disclosure: "ratios" });
  });

  it("never expands an old token when D1 gains scopes and checks the registered client", async () => {
    const { browser } = await createAccount();
    const machine = await linkMachine(browser);
    const calls = await serveMachine(machine.access_token as string);
    const agent = await connectAgent(browser);
    await env.DB.prepare("UPDATE agents SET scopes = ?, disclosure = 'amounts' WHERE client_id = ?")
      .bind(JSON.stringify(["portfolio.read", "memory.read", "memory.draft", "amounts.read"]), agent.clientId).run();
    expect(await listedTools(agent.access_token)).not.toContain("draft_thesis");
    expect((await toolCall(agent.access_token, "brief")).disclosure).toBe("ratios");
    expect(calls[0]?.grant.scopes).toEqual(["portfolio.read"]);
    await env.DB.prepare("UPDATE agents SET client_id = 'other' WHERE client_id = ?").bind(agent.clientId).run();
    expect((await mcp(agent.access_token, "tools/list")).status).toBe(401);
  });

  it("reduces a grant immediately and requires fresh consent to increase it", async () => {
    const { browser } = await createAccount();
    const machine = await linkMachine(browser);
    const calls = await serveMachine(machine.access_token as string);
    const agent = await connectAgent(browser, { precision: "amounts", read: "both", draft: "yes" });
    expect((await toolCall(agent.access_token, "brief")).disclosure).toBe("amounts");
    expect(calls.at(-1)?.grant.scopes).toContain("amounts.read");
    const home = await (await browser.fetch("/")).text();
    expect(home).toContain("Ratios only");
    const id = /action="\/account\/precision"><input type="hidden" name="id" value="([^"]+)"/.exec(home)?.[1] as string;
    expect((await browser.form("/account/precision", { id, precision: "ratios" })).status).toBe(303);
    expect((await browser.form("/account/precision", { id, precision: "amounts" })).status).toBe(400);
    expect(await (await browser.fetch("/")).text()).not.toContain("Allow amounts");
    expect((await toolCall(agent.access_token, "brief")).disclosure).toBe("ratios");
    expect(calls.at(-1)?.grant.scopes).toEqual(["portfolio.read", "memory.read", "memory.draft"]);
    await env.DB.prepare("UPDATE agents SET scopes = ? WHERE id = ?").bind('["portfolio.read"]', id).run();
    expect(await listedTools(agent.access_token)).not.toContain("theses");
    expect((await toolCall(agent.access_token, "draft_thesis")).error?.code).toBe("scope_denied");
    const refresh = await form("/token", {
      grant_type: "refresh_token",
      client_id: agent.clientId,
      refresh_token: agent.refresh_token,
    });
    expect(await refresh.json()).toMatchObject({ scope: "portfolio.read" });
    expect(calls).toHaveLength(2);
  });

  it("shows the fact behind a link only to its signed-in owner", async () => {
    const { browser } = await createAccount();
    const machine = await linkMachine(browser);
    const calls = await serveMachine(machine.access_token as string);

    const stranger = await (await exports.default.fetch(`${ORIGIN}/e/ev_b4983a07bd0f`)).text();
    expect(stranger).toContain('data-steps="signin"');
    expect(stranger).not.toContain("AMD is 6.2%");
    expect(calls).toHaveLength(0);

    const page = await browser.fetch("/e/ev_b4983a07bd0f");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Your Trading Max");
    expect(html).toContain("AMD is 6.2% of invested assets directly");
    expect(calls[0]?.tool).toBe("verify");
    expect(calls[0]?.grant.agent).toBe("owner");
    expect(calls[0]?.grant).toMatchObject({ scopes: ["portfolio.read"], disclosure: "ratios" });
    expect((await browser.fetch("/e/ev_wrong?disclosure=amounts")).status).toBe(404);
    expect(calls[1]?.grant.disclosure).toBe("ratios");
  });
});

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

describe("device authorization", () => {
  it("links Trading Max once the signed-in user confirms the code", async () => {
    const code = await deviceCode();
    expect(code.user_code).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
    expect(code.verification_uri_complete).toBe(`${ORIGIN}/device?code=${code.user_code}`);
    expect((await poll(code.device_code)).body.error).toBe("authorization_pending");

    const signedOut = await (await exports.default.fetch(code.verification_uri_complete)).text();
    expect(signedOut).toContain(code.user_code);
    expect(signedOut).toContain('data-steps="signin approve"');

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

  it("revokes the previous machine when another one links", async () => {
    const { browser } = await createAccount();
    const first = await linkMachine(browser);
    const firstLink = await openLink(first.access_token as string);
    expect(firstLink.status).toBe(101);
    await firstLink.welcome;

    const second = await linkMachine(browser);
    expect((await firstLink.closed).code).toBe(LINK.close_codes.credential_revoked);
    expect((await openLink(first.access_token as string)).status).toBe(401);
    expect((await openLink(second.access_token as string)).status).toBe(101);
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

async function connectAgent(browser: Browser, choices: Record<string, string> = {}, name?: string) {
  const clientId = await registerClient(name);
  const { verifier, challenge } = await pkce();
  const consent = await browser.fetch(authorizeUrl(clientId, challenge));
  expect(consent.status).toBe(200);
  const html = await consent.text();
  const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1];
  expect(handle).toBeTruthy();
  const approved = await browser.form("/authorize", {
    handle: handle as string,
    read: "both",
    draft: "yes",
    precision: "ratios",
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

  it("grants amounts only when the user chooses them", async () => {
    const { browser } = await createAccount();
    const agent = await connectAgent(browser, { precision: "amounts" });
    expect(agent.scope.split(" ").sort()).toEqual(["amounts.read", "memory.draft", "memory.read", "portfolio.read"]);
    const home = await (await browser.fetch("/")).text();
    expect(home).toContain("Portfolio · Memory · Drafts · Amounts");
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
  it("changes an agent's precision from its next call", async () => {
    const { browser } = await createAccount();
    const machine = await linkMachine(browser);
    const calls = await serveMachine(machine.access_token as string);
    const agent = await connectAgent(browser);
    const verify = () => mcp(agent.access_token, "tools/call", { name: "verify", arguments: { id: "ev_b4983a07bd0f" } });

    expect((await verify()).status).toBe(200);
    expect(calls.at(-1)?.grant.disclosure).toBe("ratios");

    const home = await (await browser.fetch("/")).text();
    expect(home).toContain("Allow amounts");
    const id = /action="\/account\/precision"><input type="hidden" name="id" value="([^"]+)"/.exec(home)?.[1] as string;
    expect((await browser.form("/account/precision", { id, precision: "amounts" })).status).toBe(303);
    expect(await (await browser.fetch("/")).text()).toContain("Ratios only");

    await verify();
    expect(calls.at(-1)?.grant.disclosure).toBe("amounts");
    expect(calls.at(-1)?.grant.scopes).toContain("amounts.read");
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
  });
});

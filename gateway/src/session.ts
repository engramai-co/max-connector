import { accountExists } from "./accounts";
import type { Env } from "./env";
import { readCookie, sha256Hex, signValue, verifyValue } from "./util";

const SESSION = "__Host-max-session";
const CHALLENGE = "__Host-max-challenge";
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const CHALLENGE_SECONDS = 5 * 60;

interface SessionValue {
  account: string;
  expires: number;
}

export interface Challenge {
  kind: "register" | "sign-in";
  challenge: string;
  expires: number;
}

function cookie(name: string, value: string, maxAge: number): string {
  return `${name}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

/** Sessions fail closed without a proper secret. */
function secret(env: Env): string {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) throw new Error("SESSION_SECRET is missing or too short.");
  return env.SESSION_SECRET;
}

/** The signed-in account, if the session cookie is valid and the account still exists. */
export async function sessionAccount(request: Request, env: Env): Promise<string | null> {
  const value = await verifyValue<SessionValue>(secret(env), readCookie(request, SESSION));
  if (!value || typeof value.account !== "string" || !(value.expires > Date.now())) return null;
  return (await accountExists(env.DB, value.account)) ? value.account : null;
}

export async function sessionCookie(env: Env, account: string): Promise<string> {
  const value: SessionValue = { account, expires: Date.now() + SESSION_SECONDS * 1000 };
  return cookie(SESSION, await signValue(secret(env), value), SESSION_SECONDS);
}

export function clearSession(): string {
  return cookie(SESSION, "", 0);
}

export async function challengeCookie(env: Env, challenge: Omit<Challenge, "expires">): Promise<string> {
  const value: Challenge = { ...challenge, expires: Date.now() + CHALLENGE_SECONDS * 1000 };
  return cookie(CHALLENGE, await signValue(secret(env), value), CHALLENGE_SECONDS);
}

export async function consumeChallenge(request: Request, env: Env, kind: Challenge["kind"]): Promise<Challenge | null> {
  const value = await verifyValue<Challenge>(secret(env), readCookie(request, CHALLENGE));
  if (!value || value.kind !== kind || !(value.expires > Date.now())) return null;
  const used = await env.DB
    .prepare("INSERT INTO used_passkey_challenges (challenge_hash, expires_at) VALUES (?, ?) ON CONFLICT DO NOTHING")
    .bind(await sha256Hex(value.challenge), value.expires)
    .run();
  return used.meta.changes === 1 ? value : null;
}

export function clearChallenge(): string {
  return cookie(CHALLENGE, "", 0);
}

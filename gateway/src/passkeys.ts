/** Passkey registration and sign-in. Accounts have no passwords and no email. */
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";

import { createAccountWithPasskey, findPasskey, usePasskey } from "./accounts";
import type { Env } from "./env";
import { challengeCookie, clearChallenge, readChallenge, sessionCookie } from "./session";
import { json, sameOrigin } from "./util";

/** The relying party: the public host, or a parent domain of it set in PASSKEY_RP_ID. */
export function relyingParty(env: Env): string {
  return env.PASSKEY_RP_ID || new URL(env.PUBLIC_ORIGIN).hostname;
}

const ALGORITHMS = [-7, -257]; // ES256, RS256

function fail(error: string, status = 400): Response {
  return json({ error }, status);
}

async function body<T>(request: Request): Promise<T | null> {
  try {
    return (await request.json()) as T;
  } catch {
    return null;
  }
}

export async function passkeyRoute(request: Request, env: Env, pathname: string): Promise<Response | null> {
  if (!pathname.startsWith("/auth/")) return null;
  if (request.method !== "POST") return fail("method_not_allowed", 405);
  if (!sameOrigin(request, env.PUBLIC_ORIGIN)) return fail("forbidden", 403);
  const rpID = relyingParty(env);

  switch (pathname) {
    case "/auth/register/options": {
      const date = new Date().toISOString().slice(0, 10);
      const options = await generateRegistrationOptions({
        rpName: "Max Connect",
        rpID,
        userName: `Trading Max · ${date}`,
        userDisplayName: `Trading Max · ${date}`,
        attestationType: "none",
        authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
        supportedAlgorithmIDs: ALGORITHMS,
      });
      const cookie = await challengeCookie(env, { kind: "register", challenge: options.challenge });
      return json(options, 200, { "Set-Cookie": cookie });
    }
    case "/auth/register/verify": {
      const challenge = await readChallenge(request, env, "register");
      const response = await body<RegistrationResponseJSON>(request);
      if (challenge === null) return fail("expired");
      if (response === null) return fail("invalid_request");
      let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
      try {
        verification = await verifyRegistrationResponse({
          response,
          expectedChallenge: challenge.challenge,
          expectedOrigin: env.PUBLIC_ORIGIN,
          expectedRPID: rpID,
          requireUserVerification: false,
          supportedAlgorithmIDs: ALGORITHMS,
        });
      } catch {
        return fail("not_verified");
      }
      if (!verification.verified) return fail("not_verified");
      const { credential } = verification.registrationInfo;
      if (await findPasskey(env.DB, credential.id)) return fail("not_verified");
      const account = await createAccountWithPasskey(env.DB, {
        id: credential.id,
        publicKey: credential.publicKey,
        counter: credential.counter,
        transports: credential.transports ?? [],
      });
      console.log(JSON.stringify({ event: "account_created" }));
      return signedIn(env, account);
    }
    case "/auth/signin/options": {
      const options = await generateAuthenticationOptions({ rpID, allowCredentials: [], userVerification: "preferred" });
      const cookie = await challengeCookie(env, { kind: "sign-in", challenge: options.challenge });
      return json(options, 200, { "Set-Cookie": cookie });
    }
    case "/auth/signin/verify": {
      const challenge = await readChallenge(request, env, "sign-in");
      const response = await body<AuthenticationResponseJSON>(request);
      if (challenge === null) return fail("expired");
      if (response === null || typeof response.id !== "string") return fail("invalid_request");
      const passkey = await findPasskey(env.DB, response.id);
      if (passkey === null) return fail("unknown_passkey");
      let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
      try {
        verification = await verifyAuthenticationResponse({
          response,
          expectedChallenge: challenge.challenge,
          expectedOrigin: env.PUBLIC_ORIGIN,
          expectedRPID: rpID,
          requireUserVerification: false,
          credential: {
            id: passkey.id,
            publicKey: new Uint8Array(passkey.public_key),
            counter: passkey.counter,
            transports: JSON.parse(passkey.transports ?? "[]") as never,
          },
        });
      } catch {
        return fail("not_verified");
      }
      if (!verification.verified) return fail("not_verified");
      await usePasskey(env.DB, passkey.id, verification.authenticationInfo.newCounter);
      return signedIn(env, passkey.account_id);
    }
  }
  return fail("not_found", 404);
}

async function signedIn(env: Env, account: string): Promise<Response> {
  const headers = new Headers();
  headers.append("Set-Cookie", await sessionCookie(env, account));
  headers.append("Set-Cookie", clearChallenge());
  return json({ ok: true }, 200, headers);
}

// Minimal software WebAuthn authenticator (ES256, "none" attestation) for tests.
// Uses only Web Crypto, TextEncoder, Uint8Array and btoa/atob so it runs in Workers.

type Bytes = Uint8Array<ArrayBuffer>;

export interface RegistrationResponse {
  id: string;
  rawId: string;
  type: "public-key";
  response: { clientDataJSON: string; attestationObject: string; transports: "internal"[] };
  clientExtensionResults: Record<string, never>;
  authenticatorAttachment: "platform";
}

export interface AuthenticationResponse {
  id: string;
  rawId: string;
  type: "public-key";
  response: { clientDataJSON: string; authenticatorData: string; signature: string; userHandle?: string };
  clientExtensionResults: Record<string, never>;
  authenticatorAttachment: "platform";
}

// ---- encoding helpers ----

const utf8 = (s: string): Bytes => new TextEncoder().encode(s) as Bytes;

function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function uint(value: number, bytes: 2 | 4): Bytes {
  const out = new Uint8Array(bytes);
  for (let i = bytes - 1; i >= 0; i--, value = Math.floor(value / 256)) out[i] = value & 0xff;
  return out;
}

function toBase64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256(data: Bytes): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

// ---- minimal CBOR encoder ----

type CborValue = number | string | Uint8Array | Map<number | string, CborValue> | Record<string, never>;

function cborHead(major: number, n: number): Bytes {
  const m = major << 5;
  if (n < 24) return new Uint8Array([m | n]);
  if (n < 0x100) return new Uint8Array([m | 24, n]);
  if (n < 0x10000) return concat(new Uint8Array([m | 25]), uint(n, 2));
  return concat(new Uint8Array([m | 26]), uint(n, 4));
}

function cbor(value: CborValue): Bytes {
  if (typeof value === "number") return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
  if (typeof value === "string") {
    const b = utf8(value);
    return concat(cborHead(3, b.length), b);
  }
  if (value instanceof Uint8Array) return concat(cborHead(2, value.length), value);
  const entries: [number | string, CborValue][] = value instanceof Map ? [...value] : Object.entries(value);
  return concat(cborHead(5, entries.length), ...entries.flatMap(([k, v]) => [cbor(k), cbor(v)]));
}

// Web Crypto returns ECDSA signatures as raw r||s; WebAuthn expects ASN.1 DER.
function rawToDer(raw: Uint8Array): Bytes {
  const integer = (bytes: Uint8Array): Bytes => {
    let i = 0;
    while (i < bytes.length - 1 && bytes[i] === 0) i++;
    let v = bytes.slice(i);
    if ((v[0] ?? 0) & 0x80) v = concat(new Uint8Array([0]), v);
    return concat(new Uint8Array([0x02, v.length]), v);
  };
  const body = concat(integer(raw.slice(0, 32)), integer(raw.slice(32)));
  return concat(new Uint8Array([0x30, body.length]), body);
}

// ---- authenticator ----

export class SoftwareAuthenticator {
  private counter = 0;
  private userHandle?: string;
  userVerified = true;
  countSignatures = true;

  private constructor(
    private readonly keys: CryptoKeyPair,
    private readonly rawId: Bytes,
  ) {}

  static async create(): Promise<SoftwareAuthenticator> {
    const keys = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    return new SoftwareAuthenticator(keys, crypto.getRandomValues(new Uint8Array(16)));
  }

  get credentialId(): string {
    return toBase64url(this.rawId);
  }

  async register(
    options: { challenge: string; rp: { id?: string; name: string }; user: { id: string; name: string; displayName: string } },
    origin: string,
  ): Promise<RegistrationResponse> {
    const rpId = options.rp.id ?? new URL(origin).hostname;
    this.userHandle = options.user.id;

    // Uncompressed point: 0x04 || x (32) || y (32).
    const point = new Uint8Array((await crypto.subtle.exportKey("raw", this.keys.publicKey)) as ArrayBuffer);
    const coseKey = new Map<number, CborValue>([
      [1, 2], // kty: EC2
      [3, -7], // alg: ES256
      [-1, 1], // crv: P-256
      [-2, point.slice(1, 33)],
      [-3, point.slice(33, 65)],
    ]);
    const authData = concat(
      await sha256(utf8(rpId)),
      new Uint8Array([this.userVerified ? 0x45 : 0x41]),
      uint(this.counter, 4),
      new Uint8Array(16), // AAGUID
      uint(this.rawId.length, 2),
      this.rawId,
      cbor(coseKey),
    );
    const attestationObject = cbor(new Map<string, CborValue>([["fmt", "none"], ["attStmt", {}], ["authData", authData]]));
    const clientDataJSON = utf8(
      JSON.stringify({ type: "webauthn.create", challenge: options.challenge, origin, crossOrigin: false }),
    );

    return {
      id: this.credentialId,
      rawId: this.credentialId,
      type: "public-key",
      response: {
        clientDataJSON: toBase64url(clientDataJSON),
        attestationObject: toBase64url(attestationObject),
        transports: ["internal"],
      },
      clientExtensionResults: {},
      authenticatorAttachment: "platform",
    };
  }

  async authenticate(options: { challenge: string; rpId?: string }, origin: string): Promise<AuthenticationResponse> {
    const rpId = options.rpId ?? new URL(origin).hostname;
    if (this.countSignatures) this.counter += 1;

    const authData = concat(await sha256(utf8(rpId)), new Uint8Array([this.userVerified ? 0x05 : 0x01]), uint(this.counter, 4));
    const clientDataJSON = utf8(
      JSON.stringify({ type: "webauthn.get", challenge: options.challenge, origin, crossOrigin: false }),
    );
    const rawSig = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      this.keys.privateKey,
      concat(authData, await sha256(clientDataJSON)),
    );

    return {
      id: this.credentialId,
      rawId: this.credentialId,
      type: "public-key",
      response: {
        clientDataJSON: toBase64url(clientDataJSON),
        authenticatorData: toBase64url(authData),
        signature: toBase64url(rawToDer(new Uint8Array(rawSig))),
        userHandle: this.userHandle,
      },
      clientExtensionResults: {},
      authenticatorAttachment: "platform",
    };
  }
}

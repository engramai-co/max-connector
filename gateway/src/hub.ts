import { DurableObject } from "cloudflare:workers";

import { errorCode, LINK, type Grant } from "./contract";
import type { Env } from "./env";

/** Set by the Worker after it checks the machine credential. */
export const ACCOUNT_HEADER = "X-Max-Account";
/** The linked machine behind the credential; absent for the demo machine. */
export const MACHINE_HEADER = "X-Max-Machine";

export interface CallRequest {
  tool: string;
  arguments: Record<string, unknown>;
  grant: Grant;
  machine?: string | null;
  deadlineMs: number;
  idempotencyKey?: string;
}

export type CallReply =
  | { type: "result"; pack: unknown }
  | { type: "error"; code: string; lastSeen?: string | null };

export interface MachineStatus {
  online: boolean;
  app: string | null;
  lastSeen: string | null;
}

/** Call the hub over RPC. Packs are plain JSON, which RPC typing cannot express. */
export async function ask(hub: DurableObjectStub<AccountHub>, request: CallRequest): Promise<CallReply> {
  return (await hub.call(request)) as unknown as CallReply;
}

interface Attachment {
  account: string;
  machine?: string;
  ready: boolean;
  app?: string;
  connectedAt: number;
}

interface Pending {
  resolve: (reply: CallReply | Promise<CallReply>) => void;
  timer: ReturnType<typeof setTimeout>;
}

const MACHINE = "machine";
const MAX_IN_FLIGHT = 16;
const GRACE_MS = 1000;
const HEARTBEAT_LIMIT_MS = LINK.heartbeat_seconds * 2500;

/**
 * One hub per account. It holds the WebSocket that Trading Max opened and
 * routes each agent call over it. It keeps no fact packs: only when the
 * machine was last seen.
 */
export class AccountHub extends DurableObject<Env> {
  private readonly pending = new Map<string, Pending>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Heartbeats are answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(LINK.ping, LINK.pong));
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket upgrade.\n", { status: 426 });
    }
    const account = request.headers.get(ACCOUNT_HEADER);
    if (!account) return new Response("Missing account.\n", { status: 400 });
    for (const previous of this.ctx.getWebSockets(MACHINE)) {
      previous.close(LINK.close_codes.replaced, "Another connection replaced this one.");
    }
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [MACHINE]);
    const machine = request.headers.get(MACHINE_HEADER);
    const attachment: Attachment = {
      account,
      ...(machine ? { machine } : {}),
      ready: false,
      connectedAt: Date.now(),
    };
    server.serializeAttachment(attachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== "string") {
      socket.close(LINK.close_codes.protocol_error, "Text frames only.");
      return;
    }
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      socket.close(LINK.close_codes.protocol_error, "Invalid JSON.");
      return;
    }
    const attachment = socket.deserializeAttachment() as Attachment;
    if (!attachment.ready) {
      await this.greet(socket, attachment, message);
      return;
    }
    if ((message.type !== "result" && message.type !== "error") || typeof message.id !== "string") return;
    const waiting = this.pending.get(message.id);
    if (waiting === undefined) return; // A late answer after its deadline.
    this.pending.delete(message.id);
    clearTimeout(waiting.timer);
    waiting.resolve(
      message.type === "result"
        ? { type: "result", pack: message.pack }
        : { type: "error", code: errorCode(message.code) },
    );
  }

  override async webSocketClose(socket: WebSocket, code: number): Promise<void> {
    try {
      socket.close(code === 1005 || code === 1006 ? 1000 : code, "Closing.");
    } catch {
      // Already closed by the runtime.
    }
    await this.lost(socket);
  }

  override async webSocketError(socket: WebSocket): Promise<void> {
    await this.lost(socket);
  }

  /** Route one agent call to the machine and wait for its answer. */
  async call(request: CallRequest): Promise<CallReply> {
    if (request.machine === null) return { type: "error", code: "machine_not_linked" };
    const socket = this.readySocket();
    if (socket === null) return this.offline();
    const attachment = socket.deserializeAttachment() as Attachment;
    if (request.machine && attachment.machine !== request.machine) return { type: "error", code: "machine_offline" };
    const heartbeat = this.ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? 0;
    const seen = Math.max(heartbeat, attachment.connectedAt);
    if (Date.now() - seen > HEARTBEAT_LIMIT_MS) {
      await this.ctx.storage.put("lastSeen", seen);
      socket.close(1011, "Heartbeat lost.");
      return this.offline();
    }
    if (this.pending.size >= MAX_IN_FLIGHT) return { type: "error", code: "rate_limited" };
    const id = `c_${crypto.randomUUID().replaceAll("-", "")}`;
    const deadlineMs = Math.max(100, Math.min(request.deadlineMs, 30_000));
    return new Promise<CallReply>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ type: "error", code: "deadline_exceeded" });
      }, deadlineMs + GRACE_MS);
      this.pending.set(id, { resolve, timer });
      try {
        socket.send(
          JSON.stringify({
            type: "call",
            id,
            tool: request.tool,
            arguments: request.arguments,
            grant: request.grant,
            deadline_ms: deadlineMs,
            ...(request.idempotencyKey ? { idempotency_key: request.idempotencyKey } : {}),
          }),
        );
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve(this.offline());
      }
    });
  }

  async status(): Promise<MachineStatus> {
    const socket = this.readySocket();
    const lastSeen = await this.ctx.storage.get<number>("lastSeen");
    const machine = await this.ctx.storage.get<{ app: string }>("machine");
    return {
      online: socket !== null,
      app: machine?.app ?? null,
      lastSeen: socket !== null ? new Date().toISOString() : lastSeen ? new Date(lastSeen).toISOString() : null,
    };
  }

  /** Close the link of a machine whose credential was revoked. It does not reconnect. */
  async disconnect(machine: string): Promise<void> {
    for (const socket of this.ctx.getWebSockets(MACHINE)) {
      if ((socket.deserializeAttachment() as Attachment | null)?.machine !== machine) continue;
      try {
        socket.close(LINK.close_codes.credential_revoked, "This machine was unlinked.");
      } catch {
        // Already closed.
      }
      await this.lost(socket);
    }
  }

  /** A machine was linked to this account; until one is, calls say so. */
  async linked(): Promise<void> {
    await this.ctx.storage.put("linked", true);
  }

  /** The account's machine was unlinked and none replaced it. */
  async unlinked(machine: string): Promise<void> {
    await this.ctx.storage.put("linked", false);
    await this.disconnect(machine);
  }

  private async greet(socket: WebSocket, attachment: Attachment, message: Record<string, unknown>) {
    if (message.type !== "hello") {
      socket.close(LINK.close_codes.protocol_error, "Expected hello.");
      return;
    }
    if (message.protocol !== LINK.protocol || message.contract !== LINK.contract) {
      await this.ctx.storage.put("outdated", Date.now());
      socket.close(LINK.close_codes.machine_outdated, `Needs ${LINK.protocol} and ${LINK.contract}.`);
      return;
    }
    const app = typeof message.app === "string" ? message.app.slice(0, 64) : "unknown";
    const ready: Attachment = { ...attachment, ready: true, app };
    socket.serializeAttachment(ready);
    await this.ctx.storage.put("machine", { app, connectedAt: attachment.connectedAt });
    await this.ctx.storage.put("linked", true);
    await this.ctx.storage.delete("outdated");
    socket.send(
      JSON.stringify({
        type: "welcome",
        account: attachment.account,
        heartbeat_seconds: LINK.heartbeat_seconds,
      }),
    );
  }

  private readySocket(except?: WebSocket): WebSocket | null {
    for (const socket of this.ctx.getWebSockets(MACHINE)) {
      if (socket === except || socket.readyState !== WebSocket.OPEN) continue;
      if ((socket.deserializeAttachment() as Attachment | null)?.ready) return socket;
    }
    return null;
  }

  private async lost(socket: WebSocket): Promise<void> {
    const attachment = socket.deserializeAttachment() as Attachment | null;
    if (attachment?.ready) await this.ctx.storage.put("lastSeen", Date.now());
    if (this.readySocket(socket) !== null) return;
    for (const [id, waiting] of this.pending) {
      clearTimeout(waiting.timer);
      this.pending.delete(id);
      waiting.resolve(this.offline());
    }
  }

  private async offline(): Promise<CallReply> {
    if (await this.ctx.storage.get<number>("outdated")) return { type: "error", code: "machine_outdated" };
    if ((await this.ctx.storage.get<boolean>("linked")) !== true) return { type: "error", code: "machine_not_linked" };
    const lastSeen = await this.ctx.storage.get<number>("lastSeen");
    return {
      type: "error",
      code: "machine_offline",
      lastSeen: lastSeen ? new Date(lastSeen).toISOString() : null,
    };
  }
}

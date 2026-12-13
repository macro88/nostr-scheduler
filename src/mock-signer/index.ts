import { schnorr } from "@noble/curves/secp256k1.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { WebSocket, type RawData } from "ws";
import { hexPubkey, unixSeconds, type HexPubkey, type RelayUrl, type UnixSeconds } from "../domain/brand.ts";
import { npubFromPubkey } from "../domain/bech32.ts";
import { canonicalId, parseRawEvent, parseSignedEvent, type RawEvent } from "../domain/event.ts";
import { runtimeMode } from "../mode.ts";
import type { EventTag, Npub, SignedEvent, Signer, UnsignedEvent } from "../domain/types.ts";
import { LOGIN_KIND } from "../auth/challenge.ts";
import { createSession, decryptPayload, encryptPayload, signKind24133 } from "../signers/nip46-session.ts";
import { SIGN_EVENT_PERMISSION } from "../signers/nip46.ts";

export function createMockSigner(
  env: NodeJS.ProcessEnv = process.env,
): Signer & {
  npub: Npub;
  signFixture(body: { kind: number; created_at: UnixSeconds; tags: readonly EventTag[]; content: string }): RawEvent;
} {
  if (runtimeMode(env) === "production") {
    throw new Error("mock signer is available only in test or demo mode");
  }
  const secretKey = schnorr.utils.randomSecretKey();
  const pubkey = hexPubkey(bytesToHex(schnorr.getPublicKey(secretKey)));
  return {
    ref: { kind: "mock" },
    pubkey,
    npub: npubFromPubkey(pubkey),
    async signEvent(event: UnsignedEvent): Promise<SignedEvent> {
      if (runtimeMode(env) === "production") {
        throw new Error("mock signer is available only in test or demo mode");
      }
      if (event.pubkey !== pubkey) throw new Error("event pubkey does not match the mock signer");
      if (event.kind !== 1) throw new Error("mock signer only signs kind 1");
      const id = canonicalId(event);
      const sig = bytesToHex(schnorr.sign(hexToBytes(id), secretKey));
      return parseSignedEvent({ ...event, id, sig });
    },
    signFixture(body): RawEvent {
      if (runtimeMode(env) === "production") {
        throw new Error("mock signer is available only in test or demo mode");
      }
      if (!Number.isInteger(body.kind) || body.kind < 0) throw new Error("fixture kind must be a non-negative integer");
      const event = {
        pubkey,
        created_at: body.created_at,
        kind: body.kind,
        tags: body.tags,
        content: body.content,
      };
      const id = canonicalId(event);
      const sig = bytesToHex(schnorr.sign(hexToBytes(id), secretKey));
      return parseRawEvent({ ...event, id, sig });
    },
  };
}

function textOf(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  return data.toString("utf8");
}

type MockBunker = {
  user: ReturnType<typeof createMockSigner>;
  bunker: ReturnType<typeof createSession>;
  secret: string;
  permissions: string[];
};

function waitOpen(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", () => reject(new Error("mock bunker failed to connect")));
  });
}

function respondToBunker(ws: WebSocket, state: MockBunker, data: RawData): void {
  void (async () => {
    let message: unknown;
    try {
      message = JSON.parse(textOf(data));
    } catch {
      return;
    }
    if (!Array.isArray(message) || message[0] !== "EVENT") return;
    const raw = parseRawEvent(message[2]);
    if (raw.kind !== 24133) return;
    const body = JSON.parse(decryptPayload(raw.content, state.bunker.secretKey, raw.pubkey)) as {
      id?: string;
      method?: string;
      params?: string[];
    };
    const params = body.params ?? [];
    let result = "";
    if (body.method === "connect") {
      const provided = params[1] ?? "";
      const perms = params[2] ?? "";
      state.permissions.push(perms);
      if (provided !== state.secret || perms !== SIGN_EVENT_PERMISSION || /encrypt|decrypt/.test(perms)) return;
      result = "ack";
    } else if (body.method === "get_public_key") {
      result = state.user.pubkey;
    } else if (body.method === "sign_event") {
      const unsigned = JSON.parse(params[0] ?? "{}") as {
        kind?: number;
        created_at?: number;
        tags?: EventTag[];
        content?: string;
      };
      if (unsigned.kind === LOGIN_KIND) {
        result = JSON.stringify(
          state.user.signFixture({
            kind: LOGIN_KIND,
            created_at: unixSeconds(unsigned.created_at ?? 0),
            tags: unsigned.tags ?? [],
            content: unsigned.content ?? "",
          }),
        );
      } else if (unsigned.kind === 1) {
        result = JSON.stringify(
          await state.user.signEvent({
            kind: 1,
            pubkey: state.user.pubkey,
            created_at: unixSeconds(unsigned.created_at ?? 0),
            tags: unsigned.tags ?? [],
            content: unsigned.content ?? "",
          }),
        );
      } else {
        return;
      }
    } else {
      return;
    }
    const content = encryptPayload(JSON.stringify({ id: body.id, result }), state.bunker.secretKey, raw.pubkey);
    const response = signKind24133({
      session: state.bunker,
      remotePubkey: raw.pubkey,
      content,
      createdAt: unixSeconds(Math.floor(Date.now() / 1000)),
    });
    ws.send(JSON.stringify(["EVENT", response]));
  })();
}

export async function startMockBunker(
  relay: RelayUrl,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ uri: string; pubkey: HexPubkey; permissions: string[]; close: () => void }> {
  const user = createMockSigner(env);
  const bunker = createSession();
  const permissions: string[] = [];
  const secret = "demo-connection";
  const uri = `bunker://${bunker.pubkey}?relay=${encodeURIComponent(relay)}&secret=${secret}`;
  const ws = new WebSocket(relay);
  await waitOpen(ws);
  const state: MockBunker = { user, bunker, secret, permissions };
  ws.on("message", (data) => respondToBunker(ws, state, data));
  ws.send(JSON.stringify(["REQ", "bunker", { kinds: [24133], "#p": [bunker.pubkey] }]));
  return {
    uri,
    pubkey: user.pubkey,
    permissions,
    close() {
      ws.close();
    },
  };
}

export async function answerNostrConnect(
  connectUri: string,
  env: NodeJS.ProcessEnv = process.env,
  user: ReturnType<typeof createMockSigner> = createMockSigner(env),
): Promise<{ pubkey: HexPubkey; permissions: string[]; close: () => void }> {
  let parsed: URL;
  try {
    parsed = new URL(connectUri);
  } catch {
    throw new Error("not a nostrconnect URI");
  }
  if (parsed.protocol !== "nostrconnect:") throw new Error("not a nostrconnect URI");
  const clientPubkey = hexPubkey(parsed.hostname);
  const secret = parsed.searchParams.get("secret");
  const relayCandidates = parsed.searchParams.getAll("relay");
  if (!secret) throw new Error("nostrconnect URI needs a secret");
  if (relayCandidates.length === 0) throw new Error("nostrconnect URI needs a relay");
  const perms = parsed.searchParams.get("perms") ?? "";
  const bunker = createSession();
  const permissions = perms === "" ? [] : [perms];
  const state: MockBunker = { user, bunker, secret, permissions };
  let ws: WebSocket | null = null;
  for (const candidate of relayCandidates) {
    const next = new WebSocket(candidate);
    try {
      await waitOpen(next);
      ws = next;
      break;
    } catch {
      next.close();
    }
  }
  if (!ws) throw new Error("mock bunker failed to connect");
  let announced = false;
  ws.on("message", (data) => {
    let message: unknown;
    try {
      message = JSON.parse(textOf(data));
    } catch {
      return;
    }
    if (Array.isArray(message) && message[0] === "EOSE" && !announced) {
      announced = true;
      const content = encryptPayload(JSON.stringify({ result: secret }), bunker.secretKey, clientPubkey);
      const response = signKind24133({
        session: bunker,
        remotePubkey: clientPubkey,
        content,
        createdAt: unixSeconds(Math.floor(Date.now() / 1000)),
      });
      ws.send(JSON.stringify(["EVENT", response]));
      return;
    }
    respondToBunker(ws, state, data);
  });
  ws.send(JSON.stringify(["REQ", "bunker", { kinds: [24133], "#p": [bunker.pubkey] }]));
  return {
    pubkey: user.pubkey,
    permissions,
    close() {
      ws.close();
    },
  };
}

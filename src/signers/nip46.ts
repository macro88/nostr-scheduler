import { hexPubkey, type HexPubkey, type RelayUrl, type UnixSeconds } from "../domain/brand.ts";
import { assertSamePayload, canonicalPayload, parseRawEvent, parseSignedEvent } from "../domain/event.ts";
import type { EventTag, SignedEvent, Signer, UnsignedEvent } from "../domain/types.ts";
import {
  awaitNostrConnect,
  bunkerRequest,
  loadOrCreateSession,
  type Session,
  type SessionLoadOptions,
} from "./nip46-session.ts";
import { bytesToHex, randomBytes } from "@noble/hashes/utils.js";

export const SIGN_EVENT_PERMISSION = "sign_event:1,sign_event:27235";

export class BunkerPubkeyMismatch extends Error {
  readonly code = "bunker_mismatch" as const;

  constructor() {
    super("bunker pubkey does not match the profile");
    this.name = "BunkerPubkeyMismatch";
  }
}

export function connectParams(secret: string | null): readonly [string, string, string] {
  return ["", secret ?? "", SIGN_EVENT_PERMISSION];
}

export function pairingSecret(): string {
  return bytesToHex(randomBytes(8));
}

export function buildNostrConnectUri(args: {
  clientPubkey: HexPubkey;
  relays: readonly RelayUrl[];
  secret: string;
  name?: string;
}): string {
  const params = new URLSearchParams();
  for (const relay of args.relays) params.append("relay", relay);
  params.set("secret", args.secret);
  params.set("perms", SIGN_EVENT_PERMISSION);
  params.set("name", args.name ?? "nostr-scheduler");
  return `nostrconnect://${args.clientPubkey}?${params.toString()}`;
}

export function toBunkerUri(parts: { pubkey: HexPubkey; relays: readonly RelayUrl[]; secret: string }): string {
  const params = new URLSearchParams();
  for (const relay of parts.relays) params.append("relay", relay);
  params.set("secret", parts.secret);
  return `bunker://${parts.pubkey}?${params.toString()}`;
}

export type BunkerParts = {
  readonly pubkey: HexPubkey;
  readonly relays: readonly RelayUrl[];
  readonly secret: string | null;
};

export function parseBunkerUri(uri: string): BunkerParts {
  if (!uri.startsWith("bunker://")) throw new Error("bunker URI must start with bunker://");
  const rest = uri.slice("bunker://".length);
  const splitAt = rest.indexOf("?");
  const pubkeyPart = (splitAt === -1 ? rest : rest.slice(0, splitAt)).replace(/\/$/, "");
  const params = new URLSearchParams(splitAt === -1 ? "" : rest.slice(splitAt + 1));
  const relays = params.getAll("relay").map((value) => value as RelayUrl);
  if (relays.length === 0) throw new Error("bunker URI needs a relay");
  return {
    pubkey: hexPubkey(pubkeyPart),
    relays,
    secret: params.get("secret"),
  };
}

export type Nip46Caller = (method: string, params: readonly string[]) => Promise<string>;

export function createNip46Signer(args: {
  userPubkey: HexPubkey;
  call: Nip46Caller;
}): Signer {
  return {
    ref: { kind: "nip46", bunkerUri: "bunker://configured" },
    pubkey: args.userPubkey,
    async signEvent(event: UnsignedEvent): Promise<SignedEvent> {
      const result = await args.call("sign_event", [JSON.stringify(event)]);
      let parsed: unknown;
      try {
        parsed = JSON.parse(result);
      } catch {
        throw new Error("bunker returned a result that is not JSON");
      }
      const signed = parseSignedEvent(parsed);
      assertSamePayload(event, signed);
      if (signed.pubkey !== args.userPubkey) throw new Error("bunker signed with a different pubkey");
      return signed;
    },
  };
}

type BunkerSession = {
  bunkerUri: string;
  userPubkey: HexPubkey;
  sessionDir: string;
  now: () => UnixSeconds;
  session?: SessionLoadOptions;
};

async function openBunker(args: BunkerSession): Promise<Nip46Caller> {
  const parts = parseBunkerUri(args.bunkerUri);
  const session: Session = loadOrCreateSession(args.sessionDir, args.session);
  const call: Nip46Caller = (method, params) =>
    bunkerRequest({
      session,
      bunkerPubkey: parts.pubkey,
      relays: parts.relays,
      method,
      params,
      createdAt: args.now(),
    });
  const ack = await call("connect", connectParams(parts.secret));
  if (ack !== "ack") throw new Error("bunker did not acknowledge the connection");
  const pubkey = await call("get_public_key", []);
  if (pubkey !== args.userPubkey) throw new BunkerPubkeyMismatch();
  return call;
}

export async function connectBunker(args: BunkerSession): Promise<Signer> {
  const call = await openBunker(args);
  return createNip46Signer({ userPubkey: args.userPubkey, call });
}

export type BunkerUnsigned = {
  readonly pubkey: string;
  readonly created_at: number;
  readonly kind: number;
  readonly tags: readonly EventTag[];
  readonly content: string;
};

function signatureFromBunkerResult(result: string, event: BunkerUnsigned, userPubkey: HexPubkey): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(result);
  } catch {
    throw new Error("bunker returned a result that is not JSON");
  }
  const signed = parseRawEvent(parsed);
  if (signed.pubkey !== userPubkey) throw new BunkerPubkeyMismatch();
  if (canonicalPayload(signed) !== canonicalPayload(event)) throw new Error("bunker signed a different event");
  return signed.sig;
}

export async function signWithBunker(args: BunkerSession & { event: BunkerUnsigned }): Promise<string> {
  const call = await openBunker(args);
  const result = await call("sign_event", [JSON.stringify(args.event)]);
  return signatureFromBunkerResult(result, args.event, args.userPubkey);
}

export async function openNostrConnect(args: {
  sessionDir: string;
  relays: readonly RelayUrl[];
  secret: string;
  now: () => UnixSeconds;
  session?: SessionLoadOptions;
  timeoutMs?: number;
}): Promise<{ userPubkey: HexPubkey; signAuthEvent: (event: BunkerUnsigned) => Promise<string> }> {
  const session = loadOrCreateSession(args.sessionDir, args.session);
  const found = await awaitNostrConnect({
    session,
    relays: args.relays,
    secret: args.secret,
    timeoutMs: args.timeoutMs,
  });
  const call: Nip46Caller = (method, params) =>
    bunkerRequest({
      session,
      bunkerPubkey: found.bunkerPubkey,
      relays: found.relays,
      method,
      params,
      createdAt: args.now(),
    });
  const userPubkey = hexPubkey((await call("get_public_key", [])).trim());
  return {
    userPubkey,
    signAuthEvent: async (event) => signatureFromBunkerResult(await call("sign_event", [JSON.stringify(event)]), event, userPubkey),
  };
}

export async function pairFromNostrConnect(args: {
  userPubkey: HexPubkey;
  sessionDir: string;
  relays: readonly RelayUrl[];
  secret: string;
  now: () => UnixSeconds;
  session?: SessionLoadOptions;
  timeoutMs?: number;
}): Promise<{ signer: Signer; bunkerUri: string }> {
  const session = loadOrCreateSession(args.sessionDir, args.session);
  const found = await awaitNostrConnect({
    session,
    relays: args.relays,
    secret: args.secret,
    timeoutMs: args.timeoutMs,
  });
  const bunkerUri = toBunkerUri({ pubkey: found.bunkerPubkey, relays: found.relays, secret: found.secret });
  const call: Nip46Caller = (method, params) =>
    bunkerRequest({
      session,
      bunkerPubkey: found.bunkerPubkey,
      relays: found.relays,
      method,
      params,
      createdAt: args.now(),
    });
  const pubkey = await call("get_public_key", []);
  if (pubkey !== args.userPubkey) throw new BunkerPubkeyMismatch();
  return { signer: createNip46Signer({ userPubkey: args.userPubkey, call }), bunkerUri };
}

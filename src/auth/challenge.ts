import { schnorr } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { hexToBytes } from "@noble/hashes/utils.js";
import { pubkeyFromNpub } from "../domain/bech32.ts";
import { InputError, npub, type Npub } from "../domain/brand.ts";
import { canonicalId, canonicalPayload } from "../domain/event.ts";
import type { EventTag } from "../domain/types.ts";

export const LOGIN_KIND = 27235;
export const CHALLENGE_TTL_SECONDS = 5 * 60;
export const AUTH_METHOD = "POST" as const;

const LOGIN_VERIFY_PATH = "/api/auth/verify";
const LINK_VERIFY_PATH = "/api/profiles/links";
const HOST = /^[A-Za-z0-9.:-]{1,253}$|^\[[0-9a-fA-F:]+\](?::[0-9]{1,5})?$/;

export type ChallengePurpose = "login" | "link";

export type AuthProofEvent = {
  readonly kind: typeof LOGIN_KIND;
  readonly pubkey: string;
  readonly created_at: number;
  readonly content: "";
  readonly tags: readonly [
    readonly ["u", string],
    readonly ["method", typeof AUTH_METHOD],
    readonly ["challenge", string],
  ];
};

export type AuthEventFields = {
  readonly id: string;
  readonly sig: string;
  readonly pubkey: string;
  readonly created_at: number;
  readonly kind: number;
  readonly content: string;
  readonly tags: readonly EventTag[];
};

export type AuthProofSubmission =
  | { readonly kind: "signature"; readonly signature: string }
  | { readonly kind: "event"; readonly event: AuthEventFields };

export type AuthProofFailure = "expired" | "bad_signature" | "npub_mismatch";

export function readMasterNpub(value: string): Npub {
  const trimmed = value.trim();
  const normalized = trimmed === trimmed.toUpperCase() ? trimmed.toLowerCase() : trimmed;
  const encoded = npub(normalized);
  try {
    pubkeyFromNpub(encoded);
  } catch {
    throw new InputError("npub", "expected a lowercase npub");
  }
  return encoded;
}

export function readRequestHost(host: string): string {
  if (!HOST.test(host)) throw new InputError("host", "expected a plain host");
  return host;
}

export function proofPath(purpose: ChallengePurpose): typeof LOGIN_VERIFY_PATH | typeof LINK_VERIFY_PATH {
  switch (purpose) {
    case "login":
      return LOGIN_VERIFY_PATH;
    case "link":
      return LINK_VERIFY_PATH;
    default: {
      const unreachable: never = purpose;
      return unreachable;
    }
  }
}

export function authProofEvent(input: {
  verifyUrl: string;
  challengeId: string;
  issuedAt: number;
  pubkey: string;
}): AuthProofEvent {
  return {
    kind: LOGIN_KIND,
    pubkey: input.pubkey,
    created_at: input.issuedAt,
    content: "",
    tags: [
      ["u", input.verifyUrl],
      ["method", AUTH_METHOD],
      ["challenge", input.challengeId],
    ],
  };
}

export function authEventFrom(input: {
  id: string;
  sig: string;
  pubkey: string;
  created_at: number;
  kind: number;
  content: string;
  tags: readonly (readonly string[])[];
}): AuthEventFields {
  const tags: EventTag[] = [];
  for (const tag of input.tags) {
    const [name, ...rest] = tag;
    if (name === undefined) throw new InputError("tags", "expected a tag name");
    tags.push([name, ...rest]);
  }
  return {
    id: input.id,
    sig: input.sig,
    pubkey: input.pubkey,
    created_at: input.created_at,
    kind: input.kind,
    content: input.content,
    tags,
  };
}

export function authChallengeId(tags: readonly EventTag[]): string | null {
  const found = tags.filter((tag) => tag[0] === "challenge" && tag[1] !== undefined && tag[1] !== "");
  if (found.length !== 1) return null;
  return found[0]?.[1] ?? null;
}

export function decodeNostrAuthorization(header: string): unknown {
  const trimmed = header.trim();
  const scheme = /^nostr\s+/i.exec(trimmed);
  if (!scheme) return null;
  const token = trimmed.slice(scheme[0].length).replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/_=-]+$/.test(token)) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(token, "base64").toString("utf8"));
    return parsed;
  } catch {
    return null;
  }
}

export function verifyLoginSignature(message: string, signature: string, pubkey: string): boolean {
  try {
    return schnorr.verify(hexToBytes(signature), sha256(new TextEncoder().encode(message)), hexToBytes(pubkey));
  } catch {
    return false;
  }
}

export function challengeExpired(createdAt: number, now: number): boolean {
  return now >= createdAt + CHALLENGE_TTL_SECONDS;
}

export function rejectAuthProof(input: {
  expected: AuthProofEvent;
  proof: AuthProofSubmission;
  now: number;
}): AuthProofFailure | null {
  if (input.proof.kind === "signature") {
    if (challengeExpired(input.expected.created_at, input.now)) return "expired";
    return verifyLoginSignature(canonicalPayload(input.expected), input.proof.signature, input.expected.pubkey)
      ? null
      : "bad_signature";
  }
  const event = input.proof.event;
  if (event.kind !== LOGIN_KIND) return "bad_signature";
  if (challengeExpired(event.created_at, input.now)) return "expired";
  if (event.created_at !== input.expected.created_at) return "bad_signature";
  if (event.content !== "") return "bad_signature";
  if (event.pubkey !== input.expected.pubkey) return "npub_mismatch";
  if (JSON.stringify(event.tags) !== JSON.stringify(input.expected.tags)) return "bad_signature";
  if (event.id !== canonicalId(event)) return "bad_signature";
  if (!verifyLoginSignature(canonicalPayload(event), event.sig, event.pubkey)) return "bad_signature";
  return null;
}

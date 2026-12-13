import { unixSeconds } from "../src/domain/brand.ts";
import type { EventTag } from "../src/domain/types.ts";
import { createMockSigner } from "../src/mock-signer/index.ts";

export type IssuedChallenge = {
  challengeId: string;
  verifyUrl: string;
  method: string;
  event: {
    kind: number;
    pubkey: string;
    created_at: number;
    content: string;
    tags: EventTag[];
  };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function eventTags(value: unknown): EventTag[] | null {
  if (!Array.isArray(value)) return null;
  const tags: EventTag[] = [];
  for (const tag of value) {
    if (!Array.isArray(tag) || tag.length === 0) return null;
    const parts: string[] = [];
    for (const part of tag) {
      if (typeof part !== "string") return null;
      parts.push(part);
    }
    const [name, ...rest] = parts;
    if (name === undefined) return null;
    tags.push([name, ...rest]);
  }
  return tags;
}

export function readIssuedChallenge(value: unknown): IssuedChallenge {
  if (!isRecord(value) || typeof value.challengeId !== "string" || typeof value.verifyUrl !== "string" || typeof value.method !== "string") {
    throw new Error("expected a NIP-98 challenge");
  }
  if (!isRecord(value.event)) throw new Error("expected a NIP-98 challenge");
  const tags = eventTags(value.event.tags);
  if (
    tags === null ||
    typeof value.event.kind !== "number" ||
    typeof value.event.pubkey !== "string" ||
    typeof value.event.created_at !== "number" ||
    typeof value.event.content !== "string"
  ) {
    throw new Error("expected a NIP-98 challenge");
  }
  return {
    challengeId: value.challengeId,
    verifyUrl: value.verifyUrl,
    method: value.method,
    event: {
      kind: value.event.kind,
      pubkey: value.event.pubkey,
      created_at: value.event.created_at,
      content: value.event.content,
      tags,
    },
  };
}

export function signIssuedChallenge(signer: ReturnType<typeof createMockSigner>, issued: IssuedChallenge): string {
  return signer.signFixture({
    kind: issued.event.kind,
    created_at: unixSeconds(issued.event.created_at),
    tags: issued.event.tags,
    content: issued.event.content,
  }).sig;
}

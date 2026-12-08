import type { HexPubkey, RelayUrl } from "../domain/brand.ts";
import { parseRawEvent, type RawEvent } from "../domain/event.ts";
import type { OutlierSignals } from "../domain/research.ts";
import { fetchFromRelay } from "../test-relay/client.ts";

export const OUTLIER_NOTE_LIMIT = 50;
export const PERFORMANCE_NOTE_LIMIT = 100;

const SIGNAL_KIND = {
  1: "replies",
  6: "reposts",
  7: "reactions",
  9735: "zaps",
} as const;

type SignalKind = keyof typeof SIGNAL_KIND;

export type SignalTally = Record<(typeof SIGNAL_KIND)[SignalKind], number>;

export type RelayQueries = { count: number };

function signalKinds(): number[] {
  return Object.keys(SIGNAL_KIND).map((key) => Number(key));
}

function isSignalKind(kind: number): kind is SignalKind {
  return Object.hasOwn(SIGNAL_KIND, kind);
}

export function emptyTally(): SignalTally {
  return { replies: 0, reposts: 0, reactions: 0, zaps: 0 };
}

async function readPublicEvents(
  relays: readonly RelayUrl[],
  filter: Record<string, unknown>,
  queries: RelayQueries,
): Promise<Map<string, RawEvent>> {
  const merged = new Map<string, RawEvent>();
  let ok = 0;
  let failure: Error | undefined;
  for (const relay of relays) {
    queries.count += 1;
    try {
      const rows = await fetchFromRelay(relay, filter, { strict: true });
      ok += 1;
      for (const row of rows) {
        try {
          const event = parseRawEvent(row);
          if (!merged.has(event.id)) merged.set(event.id, event);
        } catch {
          continue;
        }
      }
    } catch (error) {
      failure = error instanceof Error ? error : new Error("relay read failed");
    }
  }
  if (ok === 0) throw failure ?? new Error("relay read failed");
  return merged;
}

function byNewest(left: RawEvent, right: RawEvent): number {
  return right.created_at - left.created_at || (left.id < right.id ? -1 : 1);
}

function newest(events: Iterable<RawEvent>, accept: (event: RawEvent) => boolean, limit: number): RawEvent[] {
  return [...events].filter(accept).sort(byNewest).slice(0, limit);
}

export async function loadAuthorNotes(
  author: HexPubkey,
  relays: readonly RelayUrl[],
  queries: RelayQueries,
  limit: number,
): Promise<RawEvent[]> {
  const merged = await readPublicEvents(relays, { kinds: [1], authors: [author], limit }, queries);
  return newest(
    merged.values(),
    (event) => event.kind === 1 && event.pubkey === author && event.content.trim().length > 0,
    limit,
  );
}

export type AuthorEventFilter = {
  readonly since?: number;
  readonly until?: number;
  readonly pageSize?: number;
};

function authorFilter(
  author: HexPubkey,
  kinds: readonly number[],
  limit: number,
  range?: { readonly since?: number; readonly until?: number },
): Record<string, unknown> {
  const filter: Record<string, unknown> = { kinds: [...kinds], authors: [author], limit };
  if (range?.since !== undefined) filter.since = range.since;
  if (range?.until !== undefined) filter.until = range.until;
  return filter;
}

export async function loadAuthorEvents(
  author: HexPubkey,
  relays: readonly RelayUrl[],
  queries: RelayQueries,
  kinds: readonly number[],
  limit: number,
  filter?: AuthorEventFilter,
): Promise<RawEvent[]> {
  const allowed = new Set(kinds);
  const accept = (event: RawEvent) => allowed.has(event.kind) && event.pubkey === author;
  const pageSize = filter?.pageSize;
  if (filter === undefined || pageSize === undefined) {
    const merged = await readPublicEvents(relays, authorFilter(author, kinds, limit, filter), queries);
    return newest(merged.values(), accept, limit);
  }
  const merged = new Map<string, RawEvent>();
  let until = filter.until;
  while (merged.size < limit) {
    const page = await readPublicEvents(relays, authorFilter(author, kinds, pageSize, { since: filter.since, until }), queries);
    const rows = newest(page.values(), accept, pageSize);
    let added = 0;
    for (const event of rows) {
      if (merged.has(event.id)) continue;
      merged.set(event.id, event);
      added += 1;
    }
    if (rows.length < pageSize || added === 0) break;
    const oldest = rows[rows.length - 1];
    if (oldest === undefined) break;
    const nextUntil = oldest.created_at - 1;
    if (filter.since !== undefined && nextUntil < filter.since) break;
    if (until !== undefined && nextUntil >= until) break;
    until = nextUntil;
  }
  return newest(merged.values(), accept, limit);
}

export const FOLLOWER_CAP = 200;

const HEX_PUBKEY = /^[0-9a-f]{64}$/;

export function followerCount(authors: readonly string[], scanned: number, cap = FOLLOWER_CAP): number | null {
  if (scanned >= cap || authors.length >= cap) return null;
  return new Set(authors).size;
}

export async function loadFollowerCount(
  pubkey: HexPubkey,
  relays: readonly RelayUrl[],
  queries: RelayQueries,
): Promise<number | null> {
  if (relays.length === 0) return null;
  const events = await readPublicEvents(relays, { kinds: [3], "#p": [pubkey], limit: FOLLOWER_CAP }, queries);
  const authors: string[] = [];
  for (const event of events.values()) {
    if (event.kind !== 3 || event.pubkey === pubkey || !HEX_PUBKEY.test(event.pubkey)) continue;
    const tagged = event.tags.some((tag) => tag[0] === "p" && tag[1] === pubkey);
    if (!tagged) continue;
    authors.push(event.pubkey);
  }
  return followerCount(authors, events.size);
}

export async function loadSignalEvents(
  notes: readonly RawEvent[],
  relays: readonly RelayUrl[],
  queries: RelayQueries,
): Promise<RawEvent[]> {
  if (notes.length === 0) return [];
  const ids = notes.map((note) => note.id);
  const events = await readPublicEvents(relays, { kinds: signalKinds(), "#e": ids }, queries);
  const noteIds = new Set<string>(ids);
  return [...events.values()].filter((event) => {
    if (!isSignalKind(event.kind)) return false;
    return event.tags.some((tag) => tag[0] === "e" && tag[1] !== undefined && tag[1] !== event.id && noteIds.has(tag[1]));
  });
}

export function tallySignalEvents(notes: readonly RawEvent[], events: readonly RawEvent[]): Map<string, SignalTally> {
  const counts = new Map<string, SignalTally>();
  for (const note of notes) counts.set(note.id, emptyTally());
  const noteIds = new Set<string>(notes.map((note) => note.id));
  for (const event of events) {
    if (!isSignalKind(event.kind)) continue;
    const field = SIGNAL_KIND[event.kind];
    const tagged = new Set<string>();
    for (const tag of event.tags) {
      const target = tag[1];
      if (tag[0] !== "e" || target === undefined || target === event.id || !noteIds.has(target)) continue;
      tagged.add(target);
    }
    for (const target of tagged) {
      const tally = counts.get(target);
      if (!tally) continue;
      tally[field] += 1;
    }
  }
  return counts;
}

export async function loadSignalTallies(
  notes: readonly RawEvent[],
  relays: readonly RelayUrl[],
  queries: RelayQueries,
): Promise<Map<string, SignalTally>> {
  const events = await loadSignalEvents(notes, relays, queries);
  return tallySignalEvents(notes, events);
}

export function signalsOf(tally: SignalTally): OutlierSignals {
  return {
    replies: tally.replies,
    reposts: tally.reposts,
    reactions: tally.reactions,
    zaps: tally.zaps,
  };
}

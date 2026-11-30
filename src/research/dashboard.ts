import { InputError, type HexPubkey, type Npub, type RelayUrl, type UnixSeconds } from "../domain/brand.ts";
import type { RawEvent } from "../domain/event.ts";
import { containsPrivateKey } from "../domain/private-key.ts";
import {
  candlesFromIncrements,
  candlesFromSnapshots,
  hourHeat,
  seriesDelta,
  type Candle,
  type Timeframe,
} from "./candles.ts";
import { assignPerformanceBands } from "./performance.ts";
import { classifyPost, profileMetadata, profilePatterns, type PostType, type PostTypeMix, type ProfileMetadata } from "./profile-lookup.ts";
import { loadAuthorEvents, loadFollowerCount, loadSignalEvents, signalsOf, tallySignalEvents, type RelayQueries } from "./public-notes.ts";
import { engagementOf, meanExcluding, scoreOutlier } from "./score.ts";

export { parseTimeframe } from "./candles.ts";

export const METRIC_IDS = ["followers", "following", "notes", "replies", "engagement", "zaps"] as const;

export type MetricId = (typeof METRIC_IDS)[number];

export type MetricSeries = {
  readonly id: MetricId;
  readonly label: string;
  readonly unit: "count";
  readonly candles: readonly Candle[];
  readonly delta: { readonly absolute: number; readonly percent: number | null };
};

export type ProfileCard = {
  readonly name: string | null;
  readonly about: string | null;
  readonly picture: string | null;
  readonly banner: string | null;
  readonly nip05: string | null;
  readonly website: string | null;
  readonly npub: string;
  readonly following: number | null;
  readonly followers: number | null;
  readonly notes: number;
  readonly joinedAt: number | null;
  readonly relays: number;
  readonly zaps: number;
};

export type StripNote = {
  readonly eventId: string;
  readonly excerpt: string;
  readonly multiplier: number;
};

export type DashboardWidget =
  | { readonly kind: "profile-card"; readonly card: ProfileCard }
  | { readonly kind: "metric-candles"; readonly metric: MetricId; readonly timeframe: Timeframe; readonly series: MetricSeries }
  | { readonly kind: "post-mix"; readonly mix: PostTypeMix }
  | {
      readonly kind: "hour-heat";
      readonly timezone: string;
      readonly preferred: readonly number[];
      readonly hours: readonly { readonly hour: number; readonly posts: number; readonly engagement: number }[];
    }
  | { readonly kind: "queue-pulse"; readonly drafts: number; readonly unsigned: number; readonly queued: number; readonly sent7d: number }
  | { readonly kind: "performance-strip"; readonly top: readonly StripNote[]; readonly bottom: readonly StripNote[] }
  | {
      readonly kind: "cadence";
      readonly posts: number;
      readonly windowSeconds: number;
      readonly postsPerWeek: number | null;
      readonly medianGapSeconds: number | null;
    };

export type DashboardReport = {
  readonly profileId: string;
  readonly timeframe: Timeframe;
  readonly widgets: readonly DashboardWidget[];
  readonly series: readonly MetricSeries[];
  readonly scannedAt: number;
  readonly relayQueries: number;
  readonly relayWarning: string | null;
};

export type QueueFact = {
  readonly status: "draft" | "suggestion" | "approved" | "signed" | "queued" | "sent" | "other";
  readonly publishedAt?: number;
};

export type QueuePulse = {
  readonly drafts: number;
  readonly unsigned: number;
  readonly queued: number;
  readonly sent7d: number;
};

export type SnapshotWrite = {
  readonly metricId: MetricId;
  readonly value: number;
};

export type SnapshotLog = {
  recordSnapshots(profileId: string, capturedAt: number, rows: readonly SnapshotWrite[]): void;
  listSnapshots(profileId: string, metricId: string, until: number): readonly { value: number; capturedAt: number }[];
};

const WEEK_SECONDS = 7 * 86_400;
const NOTE_LIMIT = 100;
const HEX_PUBKEY = /^[0-9a-f]{64}$/;

const LABEL: Record<MetricId, string> = {
  followers: "Followers",
  following: "Following",
  notes: "Notes",
  replies: "Replies",
  engagement: "Engagement",
  zaps: "Zaps",
};

const CHARTS: readonly MetricId[] = ["followers", "following", "notes", "replies", "engagement", "zaps"];

type ObservedPost = {
  readonly id: string;
  readonly createdAt: number;
  readonly content: string;
  readonly type: PostType;
  readonly engagement: number;
};

type Measurement = {
  readonly metadata: ProfileMetadata;
  readonly following: number | null;
  readonly followers: number | null;
  readonly posts: readonly ObservedPost[];
  readonly signalTimes: readonly number[];
  readonly zapTimes: readonly number[];
  readonly zaps: number;
};

export function queuePulse(items: readonly QueueFact[], now: number): QueuePulse {
  const pulse = { drafts: 0, unsigned: 0, queued: 0, sent7d: 0 };
  const earliest = now - WEEK_SECONDS;
  for (const item of items) {
    if (item.status === "draft" || item.status === "suggestion") pulse.drafts += 1;
    else if (item.status === "approved") pulse.unsigned += 1;
    else if (item.status === "signed" || item.status === "queued") pulse.queued += 1;
    else if (item.status === "sent" && item.publishedAt !== undefined && item.publishedAt >= earliest && item.publishedAt <= now) {
      pulse.sent7d += 1;
    }
  }
  return pulse;
}

export function followingOf(event: RawEvent | undefined, self: string): number | null {
  if (!event) return null;
  const seen = new Set<string>();
  for (const tag of event.tags) {
    const value = tag[1];
    if (tag[0] !== "p" || value === undefined || value === self || !HEX_PUBKEY.test(value)) continue;
    seen.add(value.toLowerCase());
  }
  return seen.size;
}

function excerptOf(content: string): string {
  if (containsPrivateKey(content)) return "Hidden";
  const line = (content.split(/\r?\n/, 1)[0] ?? "").replace(/\s+/g, " ").trim();
  if (line.length <= 140) return line;
  return `${line.slice(0, 139)}…`;
}

function preferredOf(hours: readonly number[]): number[] {
  const seen = new Set<number>();
  const result: number[] = [];
  for (const hour of hours) {
    if (!Number.isInteger(hour) || hour < 0 || hour > 23 || seen.has(hour)) continue;
    seen.add(hour);
    result.push(hour);
  }
  return result;
}

function seriesFor(id: MetricId, candles: readonly Candle[]): MetricSeries {
  return { id, label: LABEL[id], unit: "count", candles, delta: seriesDelta(candles) };
}

async function measure(args: {
  pubkey: HexPubkey;
  relays: readonly RelayUrl[];
  queries: RelayQueries;
}): Promise<Measurement> {
  const [card, contacts, notes, reposts, followers] = await Promise.all([
    loadAuthorEvents(args.pubkey, args.relays, args.queries, [0], 5),
    loadAuthorEvents(args.pubkey, args.relays, args.queries, [3], 5),
    loadAuthorEvents(args.pubkey, args.relays, args.queries, [1], NOTE_LIMIT),
    loadAuthorEvents(args.pubkey, args.relays, args.queries, [6], NOTE_LIMIT),
    loadFollowerCount(args.pubkey, args.relays, args.queries),
  ]);
  const kind1 = notes.filter((event) => event.kind === 1 && event.pubkey === args.pubkey && event.content.trim().length > 0);
  const signalEvents = await loadSignalEvents(kind1, args.relays, args.queries);
  const tallies = tallySignalEvents(kind1, signalEvents);
  const posts: ObservedPost[] = [];
  for (const event of [...notes, ...reposts]) {
    if (event.pubkey !== args.pubkey) continue;
    const type = classifyPost(event);
    if (!type) continue;
    const tally = tallies.get(event.id);
    posts.push({
      id: event.id,
      createdAt: event.created_at,
      content: event.content,
      type,
      engagement: tally ? engagementOf(signalsOf(tally)) : 0,
    });
  }
  let zaps = 0;
  for (const tally of tallies.values()) zaps += tally.zaps;
  return {
    metadata: profileMetadata(card[0]?.content ?? ""),
    following: followingOf(contacts[0], args.pubkey),
    followers,
    posts,
    signalTimes: signalEvents.map((event) => event.created_at),
    zapTimes: signalEvents.filter((event) => event.kind === 9735).map((event) => event.created_at),
    zaps,
  };
}

function emptyMetadata(): ProfileMetadata {
  return profileMetadata("");
}

export async function loadDashboard(args: {
  profileId: string;
  npub: Npub;
  pubkey: HexPubkey;
  relays: readonly RelayUrl[];
  relayCount: number;
  timeframe: Timeframe;
  now: UnixSeconds;
  timeZone: string;
  preferredHours: readonly number[];
  queue: readonly QueueFact[];
  snapshots: SnapshotLog;
}): Promise<DashboardReport> {
  const queries: RelayQueries = { count: 0 };
  const zone = args.timeZone.trim() || "UTC";
  const pulse = queuePulse(args.queue, args.now);
  if (args.relays.length === 0) {
    return reportOf({
      args,
      zone,
      pulse,
      measured: null,
      warning: "This profile has no relays.",
      relayQueries: 0,
    });
  }
  try {
    const measured = await measure({ pubkey: args.pubkey, relays: args.relays, queries });
    return reportOf({ args, zone, pulse, measured, warning: null, relayQueries: queries.count });
  } catch (error) {
    if (error instanceof InputError) throw error;
    return reportOf({
      args,
      zone,
      pulse,
      measured: null,
      warning: "The relays did not answer.",
      relayQueries: queries.count,
    });
  }
}

function reportOf(input: {
  args: {
    profileId: string;
    npub: Npub;
    timeframe: Timeframe;
    now: UnixSeconds;
    relayCount: number;
    preferredHours: readonly number[];
    snapshots: SnapshotLog;
  };
  zone: string;
  pulse: QueuePulse;
  measured: Measurement | null;
  warning: string | null;
  relayQueries: number;
}): DashboardReport {
  const { args, measured } = input;
  const patterns = profilePatterns(
    (measured?.posts ?? []).map((post) => ({ createdAt: post.createdAt, content: post.content, type: post.type })),
  );
  const metadata = measured?.metadata ?? emptyMetadata();
  const noteTimes = measured ? measured.posts.filter((post) => post.type === "note").map((post) => post.createdAt) : [];
  const replyTimes = measured ? measured.posts.filter((post) => post.type === "reply").map((post) => post.createdAt) : [];
  const writes: SnapshotWrite[] = [];
  if (measured) {
    if (measured.following !== null) writes.push({ metricId: "following", value: measured.following });
    if (measured.followers !== null) writes.push({ metricId: "followers", value: measured.followers });
    writes.push(
      { metricId: "notes", value: noteTimes.length },
      { metricId: "replies", value: replyTimes.length },
      { metricId: "engagement", value: measured.posts.reduce((sum, post) => sum + post.engagement, 0) },
      { metricId: "zaps", value: measured.zaps },
    );
    args.snapshots.recordSnapshots(args.profileId, args.now, writes);
  }
  const candlesOf = (id: MetricId): readonly Candle[] => {
    if (!measured) return [];
    if (id === "followers" || id === "following") return candlesFromSnapshots(args.snapshots.listSnapshots(args.profileId, id, args.now), args.timeframe, args.now);
    if (id === "notes") return candlesFromIncrements(noteTimes, args.timeframe, args.now);
    if (id === "replies") return candlesFromIncrements(replyTimes, args.timeframe, args.now);
    if (id === "zaps") return candlesFromIncrements(measured.zapTimes, args.timeframe, args.now);
    return candlesFromIncrements(measured.signalTimes, args.timeframe, args.now);
  };
  const series = METRIC_IDS.map((id) => seriesFor(id, candlesOf(id)));
  const byId = new Map(series.map((item) => [item.id, item]));
  const joined = measured && measured.posts.length > 0 ? Math.min(...measured.posts.map((post) => post.createdAt)) : null;
  const card: ProfileCard = {
    name: metadata.name,
    about: metadata.about,
    picture: metadata.picture,
    banner: metadata.banner,
    nip05: metadata.nip05,
    website: metadata.website,
    npub: args.npub,
    following: measured ? measured.following : null,
    followers: measured ? measured.followers : null,
    notes: patterns.mix.note + patterns.mix.reply + patterns.mix.quote + patterns.mix.repost,
    joinedAt: joined,
    relays: args.relayCount,
    zaps: measured?.zaps ?? 0,
  };
  const scored = (measured?.posts ?? []).filter((post) => post.type !== "repost");
  const engagements = scored.map((post) => post.engagement);
  const bands = assignPerformanceBands(
    scored.map((post, index) => ({
      eventId: post.id,
      createdAt: post.createdAt,
      multiplier: scoreOutlier({
        baselineEngagement: meanExcluding(engagements, index),
        postEngagement: post.engagement,
      }),
    })),
  );
  const present = (note: (typeof bands.notes)[number]): StripNote => ({
    eventId: note.eventId,
    excerpt: excerptOf(scored.find((post) => post.id === note.eventId)?.content ?? ""),
    multiplier: note.multiplier,
  });
  const top = bands.notes.filter((note) => note.label === "Do more").slice(0, 3).map(present);
  const bottom = bands.notes.filter((note) => note.label === "Do less").slice(-3).reverse().map(present);
  const charts = CHARTS.flatMap((id) => {
    const item = byId.get(id);
    if (!item) return [];
    if (id === "followers" && item.candles.length === 0) return [];
    return [{ kind: "metric-candles" as const, metric: id, timeframe: args.timeframe, series: item }];
  });
  const widgets: DashboardWidget[] = [
    { kind: "profile-card", card },
    ...charts,
    { kind: "post-mix", mix: patterns.mix },
    {
      kind: "hour-heat",
      timezone: input.zone,
      preferred: preferredOf(args.preferredHours),
      hours: hourHeat(
        (measured?.posts ?? []).map((post) => ({ createdAt: post.createdAt, engagement: post.engagement })),
        args.timeframe,
        args.now,
        input.zone,
      ),
    },
    { kind: "queue-pulse", ...input.pulse },
    { kind: "performance-strip", top, bottom },
    {
      kind: "cadence",
      posts: patterns.cadence.posts,
      windowSeconds: patterns.cadence.windowSeconds,
      postsPerWeek: patterns.cadence.postsPerWeek,
      medianGapSeconds: patterns.cadence.medianGapSeconds,
    },
  ];
  return {
    profileId: args.profileId,
    timeframe: args.timeframe,
    widgets,
    series,
    scannedAt: args.now,
    relayQueries: input.relayQueries,
    relayWarning: input.warning,
  };
}

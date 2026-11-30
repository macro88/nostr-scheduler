import { unixSeconds, type HexPubkey, type Npub, type ProfileId, type RelayUrl, type UnixSeconds } from "../domain/brand.ts";
import type { RawEvent } from "../domain/event.ts";
import type { WorkItem } from "../domain/types.ts";
import {
  candlesFromIncrements,
  candlesFromSamples,
  metricLabel,
  seriesDelta,
  timeframeWindow,
  type Candle,
  type MetricId,
  type MetricSeries,
  type Timeframe,
} from "./candles.ts";
import { parseKind0Profile } from "./kind0-metadata.ts";
import { postsOf, profilePatterns, type LookupPost } from "./profile-lookup.ts";
import { assignPerformanceBands } from "./performance.ts";
import { engagementOf, meanExcluding, scoreOutlier } from "./score.ts";
import {
  emptyTally,
  loadAuthorEvents,
  loadAuthorNotes,
  loadSignalTallies,
  PERFORMANCE_NOTE_LIMIT,
  signalsOf,
  type RelayQueries,
} from "./public-notes.ts";
import type { ResearchStore } from "./store.ts";

const KIND0_LIMIT = 5;
const CONTACT_LIMIT = 3;
const NOTE_LIMIT = 200;

export type ProfileCard = {
  readonly name: string | null;
  readonly about: string | null;
  readonly picture: string | null;
  readonly banner: string | null;
  readonly nip05: string | null;
  readonly website: string | null;
  readonly npub: Npub;
  readonly following: number | null;
  readonly followers: number | null;
  readonly notes: number;
  readonly joinedAt: number | null;
};

export type DashboardWidget =
  | { kind: "profile-card"; card: ProfileCard }
  | { kind: "metric-candles"; metric: MetricId; timeframe: Timeframe; series: MetricSeries }
  | { kind: "post-mix"; mix: { note: number; reply: number; quote: number; repost: number } }
  | { kind: "hour-heat"; hours: readonly { hour: number; posts: number; engagement: number }[] }
  | { kind: "queue-pulse"; drafts: number; unsigned: number; queued: number; sent7d: number }
  | {
      kind: "performance-strip";
      top: readonly { eventId: string; excerpt: string; multiplier: number }[];
      bottom: readonly { eventId: string; excerpt: string; multiplier: number }[];
    }
  | { kind: "cadence"; postsPerWeek: number | null; medianGapSeconds: number | null };

export type DashboardReport = {
  readonly profileId: ProfileId;
  readonly timeframe: Timeframe;
  readonly widgets: readonly DashboardWidget[];
  readonly series: readonly MetricSeries[];
  readonly scannedAt: UnixSeconds;
  readonly relayQueries: number;
};

function followingCount(event: RawEvent | undefined): number | null {
  if (!event) return null;
  let count = 0;
  for (const tag of event.tags) {
    if (tag[0] === "p" && (tag[1]?.length ?? 0) > 0) count += 1;
  }
  return count;
}

function postsInWindow(posts: readonly LookupPost[], start: number, now: number): LookupPost[] {
  return posts.filter((post) => post.createdAt >= start && post.createdAt <= now);
}

function buildSeries(id: MetricId, candles: readonly Candle[]): MetricSeries {
  return { id, label: metricLabel(id), unit: "count", candles, delta: seriesDelta(candles) };
}

function hourHeat(posts: readonly LookupPost[], engagementByTime: Map<number, number>): { hour: number; posts: number; engagement: number }[] {
  const buckets = Array.from({ length: 24 }, (_, hour) => ({ hour, posts: 0, engagement: 0 }));
  for (const post of posts) {
    const hour = new Date(post.createdAt * 1000).getUTCHours();
    const row = buckets[hour];
    if (!row) continue;
    row.posts += 1;
    row.engagement += engagementByTime.get(post.createdAt) ?? 0;
  }
  return buckets;
}

function queuePulse(items: readonly WorkItem[], now: UnixSeconds): { drafts: number; unsigned: number; queued: number; sent7d: number } {
  const weekAgo = now - 7 * 86_400;
  let drafts = 0;
  let unsigned = 0;
  let queued = 0;
  let sent7d = 0;
  for (const item of items) {
    if (item.status === "draft") drafts += 1;
    if (item.status === "approved") unsigned += 1;
    if (item.status === "queued") queued += 1;
    if (item.status === "sent" && item.events[0]?.created_at !== undefined && item.events[0].created_at >= weekAgo) sent7d += 1;
  }
  return { drafts, unsigned, queued, sent7d };
}

function excerpt(content: string): string {
  const text = content.replace(/\s+/g, " ").trim();
  if (text.length <= 72) return text;
  return `${text.slice(0, 69)}…`;
}

export async function buildDashboardReport(args: {
  profileId: ProfileId;
  pubkey: HexPubkey;
  npub: Npub;
  relays: readonly RelayUrl[];
  timeframe: Timeframe;
  now: UnixSeconds;
  store: ResearchStore;
  workItems: readonly WorkItem[];
}): Promise<DashboardReport> {
  const { start, bucketSeconds } = timeframeWindow(args.timeframe, args.now);
  const queries: RelayQueries = { count: 0 };
  const emptyCard: ProfileCard = {
    name: null,
    about: null,
    picture: null,
    banner: null,
    nip05: null,
    website: null,
    npub: args.npub,
    following: null,
    followers: null,
    notes: 0,
    joinedAt: null,
  };

  if (args.relays.length === 0) {
    const pulse = queuePulse(args.workItems, args.now);
    return {
      profileId: args.profileId,
      timeframe: args.timeframe,
      widgets: [
        { kind: "profile-card", card: emptyCard },
        { kind: "queue-pulse", ...pulse },
        { kind: "cadence", postsPerWeek: null, medianGapSeconds: null },
        { kind: "post-mix", mix: { note: 0, reply: 0, quote: 0, repost: 0 } },
      ],
      series: [],
      scannedAt: args.now,
      relayQueries: 0,
    };
  }

  const [kind0, contacts, postEvents, notesRaw] = await Promise.all([
    loadAuthorEvents(args.pubkey, args.relays, queries, [0], KIND0_LIMIT),
    loadAuthorEvents(args.pubkey, args.relays, queries, [3], CONTACT_LIMIT),
    loadAuthorEvents(args.pubkey, args.relays, queries, [1, 6], NOTE_LIMIT),
    loadAuthorNotes(args.pubkey, args.relays, queries, NOTE_LIMIT),
  ]);

  const meta = parseKind0Profile(kind0[0]?.content ?? "");
  const following = followingCount(contacts[0]);
  const followers: number | null = null;

  const signalNotes = notesRaw.slice(0, PERFORMANCE_NOTE_LIMIT);
  const tallies = await loadSignalTallies(signalNotes, args.relays, queries);
  let totalEngagement = 0;
  let totalZaps = 0;
  const engagementByNote = new Map<string, number>();
  for (const note of signalNotes) {
    const tally = tallies.get(note.id);
    const signals = signalsOf(tally ?? { replies: 0, reposts: 0, reactions: 0, zaps: 0 });
    const engagement = engagementOf(signals);
    totalEngagement += engagement;
    totalZaps += signals.zaps;
    engagementByNote.set(note.id, engagement);
  }

  const posts = postsOf(postEvents, args.pubkey);
  const windowPosts = postsInWindow(posts, start, args.now);
  const patterns = profilePatterns(posts);
  const replies = windowPosts.filter((post) => post.type === "reply").length;

  const joinedCandidates = [...kind0, ...contacts, ...notesRaw].map((event) => event.created_at);
  const joinedAt = joinedCandidates.length > 0 ? Math.min(...joinedCandidates) : null;

  const card: ProfileCard = {
    ...meta,
    npub: args.npub,
    following,
    followers,
    notes: patterns.cadence.posts,
    joinedAt,
  };

  const capture = (metricId: MetricId, value: number) => {
    args.store.insertMetricSnapshot(args.profileId, metricId, value, args.now);
  };
  if (following !== null) capture("following", following);
  capture("notes", patterns.cadence.posts);
  capture("engagement", totalEngagement);
  capture("replies", replies);
  capture("zaps", totalZaps);

  const followingSamples = args.store.listMetricSnapshots(args.profileId, "following", unixSeconds(start));
  const followingCandles =
    following !== null
      ? candlesFromSamples({ samples: followingSamples, start, now: args.now, bucketSeconds })
      : candlesFromIncrements({ increments: [], start, now: args.now, bucketSeconds });

  const noteIncrements = windowPosts.map((post) => ({
    at: post.createdAt,
    amount: post.type === "repost" ? 0 : 1,
  }));
  const notesCandles = candlesFromIncrements({ increments: noteIncrements, start, now: args.now, bucketSeconds });

  const engagementIncrements = signalNotes
    .filter((note) => note.created_at >= start && note.created_at <= args.now)
    .map((note) => ({
      at: note.created_at,
      amount: engagementByNote.get(note.id) ?? 0,
    }));
  const engagementCandles = candlesFromIncrements({
    increments: engagementIncrements,
    start,
    now: args.now,
    bucketSeconds,
  });

  const replyIncrements = windowPosts
    .filter((post) => post.type === "reply")
    .map((post) => ({ at: post.createdAt, amount: 1 }));
  const repliesCandles = candlesFromIncrements({ increments: replyIncrements, start, now: args.now, bucketSeconds });

  const series: MetricSeries[] = [];
  if (following !== null) series.push(buildSeries("following", followingCandles));
  series.push(buildSeries("notes", notesCandles));
  series.push(buildSeries("engagement", engagementCandles));
  series.push(buildSeries("replies", repliesCandles));

  const engagementByPostTime = new Map<number, number>();
  for (const note of signalNotes) {
    engagementByPostTime.set(note.created_at, engagementByNote.get(note.id) ?? 0);
  }
  const heat = hourHeat(windowPosts, engagementByPostTime);

  const engagements = signalNotes.map((note) => engagementOf(signalsOf(tallies.get(note.id) ?? emptyTally())));
  const ranked = assignPerformanceBands(
    signalNotes.map((note, index) => {
      const engagement = engagements[index] ?? 0;
      const baseline = meanExcluding(engagements, index);
      return {
        eventId: note.id,
        createdAt: note.created_at,
        multiplier: scoreOutlier({ baselineEngagement: baseline, postEngagement: engagement }),
      };
    }),
  );
  const top = ranked.notes
    .filter((note) => note.band === "top")
    .slice(0, 3)
    .map((note) => ({
      eventId: note.eventId,
      excerpt: excerpt(signalNotes.find((row) => row.id === note.eventId)?.content ?? ""),
      multiplier: note.multiplier,
    }));
  const bottom = ranked.notes
    .filter((note) => note.band === "bottom")
    .slice(0, 3)
    .map((note) => ({
      eventId: note.eventId,
      excerpt: excerpt(signalNotes.find((row) => row.id === note.eventId)?.content ?? ""),
      multiplier: note.multiplier,
    }));

  const pulse = queuePulse(args.workItems, args.now);
  const primaryMetric: MetricId = following !== null ? "following" : "engagement";
  const headline =
    series.find((row) => row.id === primaryMetric) ??
    series[0] ??
    buildSeries(primaryMetric, candlesFromIncrements({ increments: [], start, now: args.now, bucketSeconds }));

  const widgets: DashboardWidget[] = [
    { kind: "profile-card", card },
    { kind: "metric-candles", metric: primaryMetric, timeframe: args.timeframe, series: headline },
    { kind: "post-mix", mix: patterns.mix },
    { kind: "hour-heat", hours: heat },
    { kind: "queue-pulse", ...pulse },
    { kind: "performance-strip", top, bottom },
    { kind: "cadence", postsPerWeek: patterns.cadence.postsPerWeek, medianGapSeconds: patterns.cadence.medianGapSeconds },
  ];

  return {
    profileId: args.profileId,
    timeframe: args.timeframe,
    widgets,
    series,
    scannedAt: args.now,
    relayQueries: queries.count,
  };
}

export function parseTimeframe(value: string | undefined): Timeframe {
  if (value === "1w" || value === "1m") return value;
  return "1d";
}
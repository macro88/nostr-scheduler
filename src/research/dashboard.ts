import { InputError, unixSeconds, type HexPubkey, type ProfileId, type UnixSeconds } from "../domain/brand.ts";
import type { RawEvent } from "../domain/event.ts";
import { containsPrivateKey } from "../domain/private-key.ts";
import type { Profile, WorkItem } from "../domain/types.ts";
import type { WorkStore } from "../work/store.ts";
import {
  candlesFromIncrements,
  candlesFromSnapshots,
  metricSeries,
  windowOf,
  type MetricId,
  type MetricSeries,
  type Timeframe,
} from "./candles.ts";
import { classifyPost, emptyMetadata, profileMetadata, profilePatterns, PROFILE_LOOKUP_LIMIT, type PostType } from "./profile-lookup.ts";
import { assignPerformanceBands } from "./performance.ts";
import { emptyTally, loadAuthorEvents, loadSignalHits, signalsOf, type RelayQueries, type SignalHit } from "./public-notes.ts";
import { engagementOf, meanExcluding, scoreOutlier } from "./score.ts";
import type { ResearchStore } from "./store.ts";

const CARD_LIMIT = 20;
const STRIP_LIMIT = 3;
const EXCERPT_LIMIT = 80;
const WEEK = 604_800;
const SNAPSHOT_LOOKBACK = 90 * 86_400;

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
  readonly replies: number;
  readonly zaps: number;
  readonly joinedAt: number | null;
};

export type DashboardWidget =
  | { readonly kind: "profile-card"; readonly card: ProfileCard }
  | { readonly kind: "metric-candles"; readonly metric: MetricId; readonly timeframe: Timeframe; readonly series: MetricSeries }
  | { readonly kind: "post-mix"; readonly mix: { readonly note: number; readonly reply: number; readonly quote: number; readonly repost: number } }
  | { readonly kind: "hour-heat"; readonly hours: readonly { readonly hour: number; readonly posts: number; readonly engagement: number }[] }
  | { readonly kind: "queue-pulse"; readonly drafts: number; readonly unsigned: number; readonly queued: number; readonly sent7d: number }
  | {
      readonly kind: "performance-strip";
      readonly top: readonly { readonly eventId: string; readonly excerpt: string; readonly multiplier: number }[];
      readonly bottom: readonly { readonly eventId: string; readonly excerpt: string; readonly multiplier: number }[];
    }
  | { readonly kind: "cadence"; readonly postsPerWeek: number | null; readonly medianGapSeconds: number | null };

export type DashboardReport = {
  readonly profileId: string;
  readonly timeframe: Timeframe;
  readonly widgets: readonly DashboardWidget[];
  readonly series: readonly MetricSeries[];
  readonly scannedAt: number;
  readonly relayQueries: number;
};

export function followingCount(event: RawEvent | undefined): number | null {
  if (!event || event.kind !== 3) return null;
  const seen = new Set<string>();
  for (const tag of event.tags) {
    const key = tag[1];
    if (tag[0] !== "p" || !key || !/^[0-9a-f]{64}$/i.test(key)) continue;
    seen.add(key.toLowerCase());
  }
  return seen.size;
}

export function hourOf(at: number, timeZone: string): number {
  try {
    const hour = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "numeric",
      hourCycle: "h23",
    })
      .formatToParts(new Date(at * 1000))
      .find((part) => part.type === "hour")?.value;
    const parsed = Number(hour);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 23) return parsed;
  } catch {
    /* UTC fallback */
  }
  return new Date(at * 1000).getUTCHours();
}

function excerptOf(content: string): string {
  const first = content.split(/\r?\n/, 1)[0] ?? "";
  const trimmed = first.replace(/\s+/g, " ").trim();
  if (trimmed.length <= EXCERPT_LIMIT) return trimmed;
  return `${trimmed.slice(0, EXCERPT_LIMIT - 1)}…`;
}

function postsOf(events: readonly RawEvent[], author: HexPubkey): { createdAt: number; content: string; type: PostType }[] {
  const posts: { createdAt: number; content: string; type: PostType }[] = [];
  for (const event of events) {
    if (event.pubkey !== author) continue;
    const type = classifyPost(event);
    if (!type) continue;
    posts.push({ createdAt: event.created_at, content: event.content, type });
  }
  return posts;
}

export function queuePulseOf(items: readonly WorkItem[], now: number): {
  drafts: number;
  unsigned: number;
  queued: number;
  sent7d: number;
} {
  let drafts = 0;
  let unsigned = 0;
  let queued = 0;
  let sent7d = 0;
  const since = now - WEEK;
  for (const item of items) {
    if (item.status === "draft" || item.status === "suggestion") drafts += 1;
    else if (item.status === "approved") unsigned += 1;
    else if (item.status === "signed" || item.status === "queued") queued += 1;
    else if (item.status === "sent" && item.publishedAt >= since) sent7d += 1;
  }
  return { drafts, unsigned, queued, sent7d };
}

function emptyHours(): { hour: number; posts: number; engagement: number }[] {
  return Array.from({ length: 24 }, (_, hour) => ({ hour, posts: 0, engagement: 0 }));
}

function capture(
  research: ResearchStore,
  profileId: ProfileId,
  now: UnixSeconds,
  values: Partial<Record<MetricId, number | null>>,
): void {
  for (const [metricId, value] of Object.entries(values) as [MetricId, number | null | undefined][]) {
    if (value === null || value === undefined || !Number.isFinite(value)) continue;
    research.captureMetric(profileId, metricId, value, now);
  }
}

function seriesFromIncrements(id: MetricId, points: readonly { at: number; increment: number }[], window: ReturnType<typeof windowOf>): MetricSeries {
  return metricSeries(id, candlesFromIncrements(points, window));
}

export async function buildDashboardReport(args: {
  profile: Profile;
  work: WorkStore;
  research: ResearchStore;
  timeframe: Timeframe;
  now: UnixSeconds;
  timeZone: string;
}): Promise<DashboardReport> {
  const at = unixSeconds(args.now);
  const window = windowOf(args.timeframe, at);
  const queries: RelayQueries = { count: 0 };
  let metadata = emptyMetadata();
  let following: number | null = null;
  let posts: { createdAt: number; content: string; type: PostType }[] = [];
  let hits: SignalHit[] = [];
  let authorNotes: RawEvent[] = [];
  let joinedAt: number | null = null;
  const relays = args.profile.relays.configured;

  if (relays.length > 0) {
    let card: RawEvent[];
    let events: RawEvent[];
    try {
      card = await loadAuthorEvents(args.profile.pubkey, relays, queries, [0, 3], CARD_LIMIT);
      events = await loadAuthorEvents(args.profile.pubkey, relays, queries, [1, 6], PROFILE_LOOKUP_LIMIT);
    } catch (error) {
      if (error instanceof InputError) throw error;
      throw new InputError("relays", "The relays did not answer.");
    }
    const kind0 = card.find((event) => event.kind === 0);
    const contact = card.find((event) => event.kind === 3);
    metadata = profileMetadata(kind0?.content ?? "");
    following = followingCount(contact);
    posts = postsOf(events, args.profile.pubkey);
    authorNotes = events.filter(
      (event) => event.kind === 1 && event.pubkey === args.profile.pubkey && event.content.trim().length > 0,
    );
    const loaded = await loadSignalHits(authorNotes, relays, queries);
    hits = loaded.hits;
    const earliest = [...card, ...events].reduce<number | null>((min, event) => {
      if (min === null || event.created_at < min) return event.created_at;
      return min;
    }, null);
    joinedAt = earliest;
  }

  const patterns = profilePatterns(posts);
  const engagementTotal = hits.length;
  const zapTotal = hits.filter((hit) => hit.field === "zaps").length;
  capture(args.research, args.profile.id, at, {
    following,
    notes: patterns.mix.note,
    replies: patterns.mix.reply,
    engagement: engagementTotal,
    zaps: zapTotal,
  });

  const since = window.startAt - SNAPSHOT_LOOKBACK;
  const followingSnaps = args.research.listMetrics(args.profile.id, "following", since);
  const series: MetricSeries[] = [];
  const followingCandles = candlesFromSnapshots(
    followingSnaps.map((row) => ({ value: row.value, capturedAt: row.capturedAt })),
    window,
  );
  if (followingCandles.length > 0) series.push(metricSeries("following", followingCandles));
  series.push(seriesFromIncrements("notes", posts.filter((post) => post.type === "note").map((post) => ({ at: post.createdAt, increment: 1 })), window));
  series.push(seriesFromIncrements("replies", posts.filter((post) => post.type === "reply").map((post) => ({ at: post.createdAt, increment: 1 })), window));
  series.push(seriesFromIncrements("engagement", hits.map((hit) => ({ at: hit.at, increment: 1 })), window));
  series.push(seriesFromIncrements("zaps", hits.filter((hit) => hit.field === "zaps").map((hit) => ({ at: hit.at, increment: 1 })), window));

  const featured = series.find((item) => item.id === "following") ?? series.find((item) => item.id === "engagement") ?? series[0];
  const hours = emptyHours();
  for (const post of posts) {
    const hour = hours[hourOf(post.createdAt, args.timeZone)];
    if (hour) hour.posts += 1;
  }
  for (const hit of hits) {
    const hour = hours[hourOf(hit.at, args.timeZone)];
    if (hour) hour.engagement += 1;
  }

  const tallies = new Map<string, ReturnType<typeof emptyTally>>();
  for (const note of authorNotes) tallies.set(note.id, emptyTally());
  for (const hit of hits) {
    const tally = tallies.get(hit.noteId);
    if (tally) tally[hit.field] += 1;
  }
  const engagements = authorNotes.map((note) => engagementOf(signalsOf(tallies.get(note.id) ?? emptyTally())));
  const scored = authorNotes.map((note, index) => ({
    eventId: note.id,
    createdAt: note.created_at,
    content: note.content,
    multiplier: scoreOutlier({
      baselineEngagement: meanExcluding(engagements, index),
      postEngagement: engagements[index] ?? 0,
    }),
  }));
  const bands = assignPerformanceBands(scored);
  const stripRow = (band: "top" | "bottom") =>
    bands.notes
      .filter((note) => note.band === band && !containsPrivateKey(note.content))
      .slice(0, STRIP_LIMIT)
      .map((note) => ({ eventId: note.eventId, excerpt: excerptOf(note.content), multiplier: note.multiplier }));

  const card: ProfileCard = {
    name: metadata.name,
    about: metadata.about,
    picture: metadata.picture,
    banner: metadata.banner,
    nip05: metadata.nip05,
    website: metadata.website,
    npub: args.profile.npub,
    following,
    followers: null,
    notes: patterns.mix.note,
    replies: patterns.mix.reply,
    zaps: zapTotal,
    joinedAt,
  };
  const pulse = queuePulseOf(args.work.list(args.profile.id), at);
  const widgets: DashboardWidget[] = [{ kind: "profile-card", card }];
  if (featured) {
    widgets.push({ kind: "metric-candles", metric: featured.id, timeframe: args.timeframe, series: featured });
  }
  widgets.push(
    { kind: "queue-pulse", ...pulse },
    { kind: "performance-strip", top: stripRow("top"), bottom: stripRow("bottom") },
    { kind: "hour-heat", hours },
  );

  return {
    profileId: args.profile.id,
    timeframe: args.timeframe,
    widgets,
    series,
    scannedAt: at,
    relayQueries: queries.count,
  };
}

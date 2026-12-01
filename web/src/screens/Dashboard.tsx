import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../api";
import { formatWhen } from "../format";
import { shortNpub } from "../npub";
import { usePendingSurface } from "../pending";
import { InlineError, LoadingBlock } from "../states";

type Timeframe = "1d" | "1w" | "1m";
type MetricId = "followers" | "following" | "notes" | "replies" | "engagement" | "zaps";
type Jump = "compose" | "sign" | "calendar";

type Candle = {
  open: number;
  high: number;
  low: number;
  close: number;
  startAt: number;
  endAt: number;
};

type MetricSeries = {
  id: MetricId;
  label: string;
  candles: Candle[];
  delta: { absolute: number; percent: number | null };
};

type ProfileCard = {
  name: string | null;
  about: string | null;
  picture: string | null;
  banner: string | null;
  nip05: string | null;
  website: string | null;
  npub: string;
  following: number | null;
  followers: number | null;
  relays: number;
  zaps: number;
  joinedAt: number | null;
};

type Mix = { note: number; reply: number; quote: number; repost: number };

type HeatHour = { hour: number; posts: number; engagement: number };

type DashboardView = {
  timeframe: Timeframe;
  scannedAt: number;
  relayWarning: string | null;
  card: ProfileCard;
  charts: MetricSeries[];
  mix: Mix;
  cadence: { posts: number; windowSeconds: number; postsPerWeek: number | null; medianGapSeconds: number | null };
  heat: { timezone: string; preferred: number[]; hours: HeatHour[] };
  queue: { drafts: number; unsigned: number; queued: number; sent7d: number };
  strip: { top: { eventId: string; excerpt: string; multiplier: number }[]; bottom: { eventId: string; excerpt: string; multiplier: number }[] };
};

const METRICS: readonly MetricId[] = ["followers", "following", "notes", "replies", "engagement", "zaps"];
const REQUIRED_CHARTS: readonly MetricId[] = ["following", "notes", "replies", "engagement", "zaps"];
const countFormat = new Intl.NumberFormat("en-GB");

function websiteLabel(href: string): string {
  try {
    const url = new URL(href);
    const host = url.host;
    const path = `${url.pathname}${url.search}${url.hash}`;
    if (path === "/" || path === "") return host;
    return `${host}${path}`.replace(/\/$/, "");
  } catch {
    return href.replace(/^https?:\/\//i, "");
  }
}

function unreadable(): Error {
  return new Error("The dashboard was unreadable.");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isCount(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

function isTimeframe(value: unknown): value is Timeframe {
  return value === "1d" || value === "1w" || value === "1m";
}

function isMetric(value: unknown): value is MetricId {
  return typeof value === "string" && METRICS.some((metric) => metric === value);
}

function nullableText(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw unreadable();
  return value;
}

function httpUrl(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) throw unreadable();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw unreadable();
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username !== "" || url.password !== "") throw unreadable();
  return value;
}

function parseCandle(value: unknown): Candle {
  if (!isRecord(value)) throw unreadable();
  const { open, high, low, close, startAt, endAt } = value;
  if (!isFiniteNumber(open) || !isFiniteNumber(high) || !isFiniteNumber(low) || !isFiniteNumber(close) || !isFiniteNumber(startAt) || !isFiniteNumber(endAt)) {
    throw unreadable();
  }
  if (startAt >= endAt || high < low || high < Math.max(open, close) || low > Math.min(open, close)) throw unreadable();
  return { open, high, low, close, startAt, endAt };
}

function parseSeries(value: unknown): MetricSeries {
  if (!isRecord(value) || !isMetric(value.id) || typeof value.label !== "string" || !Array.isArray(value.candles) || !isRecord(value.delta)) {
    throw unreadable();
  }
  if (!isFiniteNumber(value.delta.absolute) || (value.delta.percent !== null && !isFiniteNumber(value.delta.percent))) throw unreadable();
  return {
    id: value.id,
    label: value.label,
    candles: value.candles.map(parseCandle),
    delta: { absolute: value.delta.absolute, percent: value.delta.percent },
  };
}

function parseCard(value: unknown): ProfileCard {
  if (!isRecord(value) || typeof value.npub !== "string") throw unreadable();
  if (value.following !== null && !isCount(value.following)) throw unreadable();
  if (value.followers !== null && !isCount(value.followers)) throw unreadable();
  if (value.joinedAt !== null && !isCount(value.joinedAt)) throw unreadable();
  if (!isCount(value.relays) || !isCount(value.zaps)) throw unreadable();
  return {
    name: nullableText(value.name),
    about: nullableText(value.about),
    picture: httpUrl(value.picture),
    banner: httpUrl(value.banner),
    nip05: nullableText(value.nip05),
    website: httpUrl(value.website),
    npub: value.npub,
    following: value.following,
    followers: value.followers,
    relays: value.relays,
    zaps: value.zaps,
    joinedAt: value.joinedAt,
  };
}

function parseMix(value: unknown): Mix {
  if (!isRecord(value) || !isCount(value.note) || !isCount(value.reply) || !isCount(value.quote) || !isCount(value.repost)) throw unreadable();
  return { note: value.note, reply: value.reply, quote: value.quote, repost: value.repost };
}

function parseStrip(value: unknown): DashboardView["strip"]["top"] {
  if (!Array.isArray(value)) throw unreadable();
  return value.map((item) => {
    if (!isRecord(item) || typeof item.eventId !== "string" || typeof item.excerpt !== "string" || !isCount(item.multiplier)) throw unreadable();
    return { eventId: item.eventId, excerpt: item.excerpt, multiplier: item.multiplier };
  });
}

function parseReport(value: unknown): DashboardView {
  if (!isRecord(value) || !isTimeframe(value.timeframe) || !isFiniteNumber(value.scannedAt) || !Array.isArray(value.widgets)) throw unreadable();
  if (value.relayWarning !== null && typeof value.relayWarning !== "string") throw unreadable();
  let card: ProfileCard | undefined;
  const charts: MetricSeries[] = [];
  let mix: Mix | undefined;
  let cadence: DashboardView["cadence"] | undefined;
  let heat: DashboardView["heat"] | undefined;
  let queue: DashboardView["queue"] | undefined;
  let strip: DashboardView["strip"] | undefined;
  for (const widget of value.widgets) {
    if (!isRecord(widget) || typeof widget.kind !== "string") throw unreadable();
    if (widget.kind === "profile-card") card = parseCard(widget.card);
    else if (widget.kind === "metric-candles") {
      const series = parseSeries(widget.series);
      if (series.id !== widget.metric || widget.timeframe !== value.timeframe) throw unreadable();
      charts.push(series);
    } else if (widget.kind === "post-mix") mix = parseMix(widget.mix);
    else if (widget.kind === "cadence") {
      if (
        !isCount(widget.posts) ||
        !isCount(widget.windowSeconds) ||
        (widget.postsPerWeek !== null && !isCount(widget.postsPerWeek)) ||
        (widget.medianGapSeconds !== null && !isCount(widget.medianGapSeconds))
      ) {
        throw unreadable();
      }
      cadence = {
        posts: widget.posts,
        windowSeconds: widget.windowSeconds,
        postsPerWeek: widget.postsPerWeek,
        medianGapSeconds: widget.medianGapSeconds,
      };
    } else if (widget.kind === "hour-heat") {
      if (typeof widget.timezone !== "string" || widget.timezone.length === 0 || !Array.isArray(widget.hours) || !Array.isArray(widget.preferred)) throw unreadable();
      const hours = widget.hours.map((row) => {
        if (!isRecord(row) || !isCount(row.hour) || !isCount(row.posts) || !isCount(row.engagement) || row.hour > 23) throw unreadable();
        return { hour: row.hour, posts: row.posts, engagement: row.engagement };
      });
      if (hours.length !== 24 || hours.some((row, index) => row.hour !== index)) throw unreadable();
      const preferred = widget.preferred.map((hour) => {
        if (!isCount(hour) || hour > 23 || !Number.isInteger(hour)) throw unreadable();
        return hour;
      });
      heat = { timezone: widget.timezone, preferred, hours };
    } else if (widget.kind === "queue-pulse") {
      if (!isCount(widget.drafts) || !isCount(widget.unsigned) || !isCount(widget.queued) || !isCount(widget.sent7d)) throw unreadable();
      queue = { drafts: widget.drafts, unsigned: widget.unsigned, queued: widget.queued, sent7d: widget.sent7d };
    } else if (widget.kind === "performance-strip") {
      if (!isRecord(widget)) throw unreadable();
      strip = { top: parseStrip(widget.top), bottom: parseStrip(widget.bottom) };
    } else throw unreadable();
  }
  if (!card || !mix || !cadence || !heat || !queue || !strip) throw unreadable();
  if (REQUIRED_CHARTS.some((id) => !charts.some((chart) => chart.id === id))) throw unreadable();
  return { timeframe: value.timeframe, scannedAt: value.scannedAt, relayWarning: value.relayWarning, card, charts, mix, cadence, heat, queue, strip };
}

function formatCount(value: number): string {
  return countFormat.format(value);
}

function formatRate(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function formatGap(seconds: number): string {
  if (seconds < 90 * 60) return `${Math.max(1, Math.round(seconds / 60))} min`;
  if (seconds < 36 * 3600) return `${Math.max(1, Math.round(seconds / 3600))} h`;
  return `${Math.max(1, Math.round(seconds / 86400))} d`;
}

function formatPercent(value: number): string {
  const rounded = Math.round(Math.abs(value) * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${text}%`;
}

function formatMultiplier(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${text}×`;
}

function reading(series: MetricSeries): string {
  const first = series.candles[0];
  const last = series.candles[series.candles.length - 1];
  if (!first || !last) return "History builds as you revisit";
  if (series.candles.length === 1 && first.open === first.close && first.high === first.low) return "First reading";
  if (series.delta.absolute === 0 && first.open === 0 && last.close === 0) return "None in this window";
  if (series.delta.absolute === 0) return "No change";
  const direction = series.delta.absolute > 0 ? "Up" : "Down";
  const amount = formatCount(Math.abs(series.delta.absolute));
  if (series.delta.percent === null) return `${direction} ${amount} from zero`;
  return `${direction} ${amount}, ${formatPercent(series.delta.percent)}`;
}

function cadenceLine(cadence: DashboardView["cadence"]): string {
  if (cadence.posts < 2 || cadence.postsPerWeek === null || cadence.medianGapSeconds === null) return "Not enough posts for a weekly rate.";
  if (cadence.windowSeconds < 86_400) {
    return `${formatCount(cadence.posts)} posts span ${formatGap(cadence.windowSeconds)}. That is too short for a weekly rate.`;
  }
  const rate = formatRate(cadence.postsPerWeek);
  return `About ${rate} ${rate === "1" ? "post" : "posts"} a week. Typical gap ${formatGap(cadence.medianGapSeconds)}.`;
}

function zoneName(timeZone: string): string {
  if (timeZone === "UTC" || timeZone === "Etc/UTC") return "UTC";
  return timeZone.split("/").at(-1)?.replaceAll("_", " ") ?? timeZone;
}

function formatDay(seconds: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone }).format(new Date(seconds * 1000));
  } catch {
    return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(seconds * 1000));
  }
}

function Banner({ src }: { src: string | null }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="dashboard-banner" data-testid="dashboard-banner">
      {src && !failed ? (
        <img src={src} alt="" width={1200} height={240} fetchPriority="high" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      ) : null}
    </div>
  );
}

function Avatar({ src, letter }: { src: string | null; letter: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return (
      <div className="dashboard-avatar dashboard-avatar-letter" aria-hidden="true">
        {letter}
      </div>
    );
  }
  return (
    <img
      className="dashboard-avatar"
      src={src}
      alt=""
      width={84}
      height={84}
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

const METRIC_ORDER: readonly MetricId[] = ["engagement", "notes", "replies", "zaps", "followers", "following"];

function formatHour(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

function orderedCharts(charts: readonly MetricSeries[]): MetricSeries[] {
  return [...charts].sort((left, right) => METRIC_ORDER.indexOf(left.id) - METRIC_ORDER.indexOf(right.id));
}

function CandleSvg({ candles }: { candles: readonly Candle[] }) {
  const width = 160;
  const height = 36;
  const padTop = 4;
  const padBottom = 4;
  const low = Math.min(...candles.map((candle) => candle.low));
  const high = Math.max(...candles.map((candle) => candle.high));
  const min = low === high ? Math.max(0, low - 1) : low;
  const max = low === high ? low + 1 : high;
  const span = max - min;
  const slot = width / candles.length;
  const bodyWidth = candles.length === 1 ? 10 : Math.max(2, Math.min(8, slot * 0.55));
  const plot = height - padTop - padBottom;
  const y = (value: number) => padTop + ((max - value) / span) * plot;
  return (
    <svg className="dashboard-candles" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <line className="dashboard-baseline" x1={0} x2={width} y1={y(min)} y2={y(min)} />
      {candles.map((candle, index) => {
        const center = slot * index + slot / 2;
        const yOpen = y(candle.open);
        const yClose = y(candle.close);
        const flat = candle.close === candle.open;
        const body = flat ? 3 : Math.max(2, Math.abs(yClose - yOpen));
        const top = flat ? yClose - body / 2 : Math.min(yOpen, yClose);
        const tone = candle.close > candle.open ? "up" : candle.close < candle.open ? "down" : "flat";
        return (
          <g key={candle.startAt} className={`dashboard-candle dashboard-candle-${tone}`}>
            <line className="dashboard-wick" x1={center} x2={center} y1={y(candle.high)} y2={y(candle.low)} />
            <rect x={center - bodyWidth / 2} y={top} width={bodyWidth} height={body} />
          </g>
        );
      })}
    </svg>
  );
}

function MetricsTable({ charts }: { charts: readonly MetricSeries[] }) {
  return (
    <div className="dashboard-table-wrap" tabIndex={0} role="region" aria-labelledby="dashboard-charts-title">
      <table className="dashboard-table">
        <thead>
          <tr>
            <th scope="col">Metric</th>
            <th scope="col">Now</th>
            <th scope="col">Change</th>
            <th scope="col">Trend</th>
          </tr>
        </thead>
        <tbody>
          {orderedCharts(charts).map((series) => {
            const last = series.candles[series.candles.length - 1];
            return (
              <tr key={series.id} className="dashboard-metric" data-testid={`dashboard-metric-${series.id}`}>
                <th scope="row">{series.label}</th>
                <td className="dashboard-metric-value" data-testid={`dashboard-${series.id}-close`}>
                  {last ? formatCount(last.close) : "—"}
                </td>
                <td className="dashboard-metric-delta">{reading(series)}</td>
                <td>{series.candles.length > 0 ? <CandleSvg candles={series.candles} /> : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Heat({ heat }: { heat: DashboardView["heat"] }) {
  const maxPosts = Math.max(...heat.hours.map((row) => row.posts), 0);
  const maxEngagement = Math.max(...heat.hours.map((row) => row.engagement), 0);
  const posts = heat.hours.reduce((sum, row) => sum + row.posts, 0);
  const responses = heat.hours.reduce((sum, row) => sum + row.engagement, 0);
  const marks = heat.preferred.map((hour) => formatHour(hour));
  const active = heat.hours.filter((row) => row.posts > 0 || row.engagement > 0 || heat.preferred.includes(row.hour));
  const label = `${posts} posts and ${responses} responses by hour in ${zoneName(heat.timezone)}.${marks.length > 0 ? ` Preferred hours ${marks.join(", ")}.` : ""}`;
  const bar = (value: number, max: number) => (value <= 0 || max <= 0 ? "0px" : `max(4px, ${(value / max) * 100}%)`);
  return (
    <section className="dashboard-hours" aria-labelledby="dashboard-heat-title">
      <h2 id="dashboard-heat-title">When posts draw a response</h2>
      <p className="page-kicker">
        Hours in {zoneName(heat.timezone)}. The solid bar is posts. The thin bar is responses on those posts.
      </p>
      {marks.length > 0 ? (
        <p className="dashboard-preferred">Preferred hours {marks.join(", ")}.</p>
      ) : (
        <p className="page-kicker">No preferred hours are set on this profile.</p>
      )}
      {posts === 0 && responses === 0 ? (
        <p>No posts in this window to place by hour.</p>
      ) : null}
      <div className="dashboard-heat" role="img" aria-label={label} data-testid="dashboard-heat">
        {heat.hours.map((row) => (
          <div key={row.hour} className={heat.preferred.includes(row.hour) ? "dashboard-heat-col is-preferred" : "dashboard-heat-col"}>
            <div className="dashboard-heat-track">
              <span className="dashboard-heat-posts" style={{ height: bar(row.posts, maxPosts) }} />
              <span className="dashboard-heat-engagement" style={{ height: bar(row.engagement, maxEngagement) }} />
            </div>
            <span className="dashboard-heat-tick" />
            <span className="dashboard-heat-label">{row.hour % 6 === 0 ? formatHour(row.hour) : ""}</span>
          </div>
        ))}
      </div>
      {active.length > 0 ? (
        <table className="dashboard-hour-table">
          <caption className="sr">Hours with posts, responses, or a preferred mark</caption>
          <thead>
            <tr>
              <th scope="col">Hour</th>
              <th scope="col">Posts</th>
              <th scope="col">Responses</th>
            </tr>
          </thead>
          <tbody>
            {active.map((row) => (
              <tr key={row.hour} className={heat.preferred.includes(row.hour) ? "is-preferred" : undefined}>
                <th scope="row">{formatHour(row.hour)}</th>
                <td>{formatCount(row.posts)}</td>
                <td>{formatCount(row.engagement)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}

function Strip({ strip }: { strip: DashboardView["strip"] }) {
  if (strip.top.length === 0 && strip.bottom.length === 0) {
    return (
      <section aria-labelledby="dashboard-strip-title">
        <h2 id="dashboard-strip-title">Which notes drew a response</h2>
        <p>Fewer than five public notes, so there is no top or bottom yet.</p>
      </section>
    );
  }
  return (
    <section aria-labelledby="dashboard-strip-title" data-testid="dashboard-strip">
      <h2 id="dashboard-strip-title">Which notes drew a response</h2>
      <p className="page-kicker">Multiplier is this note against the rest of the scan. It is not a forecast.</p>
      <div className="dashboard-strip">
        <div>
          <h3>Drew more</h3>
          <NoteList notes={strip.top} />
        </div>
        <div>
          <h3>Drew less</h3>
          <NoteList notes={strip.bottom} />
        </div>
      </div>
    </section>
  );
}

function NoteList({ notes }: { notes: DashboardView["strip"]["top"] }) {
  if (notes.length === 0) return <p className="page-kicker">None in this scan.</p>;
  return (
    <ul className="dashboard-notes">
      {notes.map((note) => (
        <li key={note.eventId} className="dashboard-note">
          <p className="dashboard-multiplier">{formatMultiplier(note.multiplier)}</p>
          <p>{note.excerpt}</p>
        </li>
      ))}
    </ul>
  );
}

const FRAMES: readonly { id: Timeframe; label: string }[] = [
  { id: "1d", label: "Day" },
  { id: "1w", label: "Week" },
  { id: "1m", label: "Month" },
];

export function Dashboard({ profileId, onOpen }: { profileId: string; onOpen: (view: Jump) => void }) {
  const [timeframe, setTimeframe] = useState<Timeframe>("1w");
  const reportQuery = useQuery({
    queryKey: ["dashboard", profileId, timeframe],
    placeholderData: (previous, previousQuery) => (previous && previousQuery?.queryKey[1] === profileId ? previous : undefined),
    queryFn: async () => parseReport(await api<unknown>(`/api/dashboard?profileId=${encodeURIComponent(profileId)}&timeframe=${timeframe}`)),
  });
  const data = reportQuery.data;
  const fresh = data && data.timeframe === timeframe ? data : undefined;
  const surface = usePendingSurface(reportQuery.isPending && !data);
  const report = fresh ?? data;
  const card = report?.card;
  const letter = (card?.name ?? card?.npub ?? "?").trim().charAt(0).toUpperCase() || "?";

  return (
    <section className="dashboard" data-testid="dashboard" aria-label="Dashboard" aria-busy={reportQuery.isFetching}>
      <div className="dashboard-shell">
        <div className="page-head compact">
          <div className="title-row">
            <h1 id="section-title" tabIndex={-1}>
              Dashboard
            </h1>
            <p className="page-kicker">
              {report ? `Updated ${formatWhen(report.scannedAt)}. ` : null}
              Latest posts on your relays. This page does not sign or send.
            </p>
          </div>
        </div>
        {reportQuery.isPending && !data && !surface.loading ? <p className="sr">Loading dashboard</p> : null}
        {surface.loading || reportQuery.isError ? (
          <>
            <LoadingBlock pending={surface.loading} label="Loading dashboard" />
            {reportQuery.isError ? <InlineError error={reportQuery.error} fallback="The dashboard could not be loaded. Try again." /> : null}
          </>
        ) : null}
        {card && report ? (
          <>
            {report.relayWarning ? (
              <p className="dashboard-warning" role="status" data-testid="dashboard-warning">
                {report.relayWarning}
              </p>
            ) : null}
            {fresh ? (
              <section className="dashboard-now" aria-labelledby="dashboard-queue-title">
                <div className="dashboard-section-head">
                  <h2 id="dashboard-queue-title">Needs you</h2>
                  <p className="page-kicker">Open the matching section. Counts are live from this machine.</p>
                </div>
                <div className="dashboard-queue" data-testid="dashboard-queue">
                  <button type="button" className="dashboard-queue-stat" data-testid="dashboard-drafts" onClick={() => onOpen("compose")}>
                    <strong>{fresh.queue.drafts}</strong>
                    <span>Drafts</span>
                  </button>
                  <button type="button" className="dashboard-queue-stat" data-testid="dashboard-unsigned" onClick={() => onOpen("sign")}>
                    <strong>{fresh.queue.unsigned}</strong>
                    <span>To sign</span>
                  </button>
                  <button type="button" className="dashboard-queue-stat" data-testid="dashboard-queued" onClick={() => onOpen("calendar")}>
                    <strong>{fresh.queue.queued}</strong>
                    <span>Queued</span>
                  </button>
                  <div className="dashboard-queue-stat" data-testid="dashboard-sent">
                    <strong>{fresh.queue.sent7d}</strong>
                    <span>Sent in 7 days</span>
                  </div>
                </div>
              </section>
            ) : null}
            <article className="dashboard-card" data-testid="dashboard-card" aria-labelledby="dashboard-name">
              <Banner src={card.banner} />
              <div className="dashboard-card-body">
                <div className="dashboard-avatar-wrap">
                  <Avatar src={card.picture} letter={letter} />
                </div>
                <div className="dashboard-id">
                  <div className="dashboard-id-main">
                    <p id="dashboard-name" className="dashboard-name" data-testid="dashboard-name">
                      {card.name ?? shortNpub(card.npub)}
                    </p>
                    <p data-testid="dashboard-nip05">{card.nip05 ?? shortNpub(card.npub)}</p>
                    {card.about ? (
                      <p className="dashboard-about" data-testid="dashboard-about">
                        {card.about}
                      </p>
                    ) : null}
                    {card.website ? (
                      <a className="dashboard-website" href={card.website} rel="noreferrer" target="_blank" data-testid="dashboard-website">
                        {websiteLabel(card.website)}
                        <span className="sr"> (opens in a new tab)</span>
                      </a>
                    ) : null}
                    <p className="page-kicker" data-testid="dashboard-cadence">
                      {cadenceLine(report.cadence)}
                    </p>
                  </div>
                  <div className="dashboard-counts">
                    <p data-testid="dashboard-following">
                      <strong>{card.following === null ? "—" : formatCount(card.following)}</strong> following
                    </p>
                    <p data-testid="dashboard-followers">
                      <strong>{card.followers === null ? "—" : formatCount(card.followers)}</strong> followers
                    </p>
                    {card.followers === null ? <p className="page-kicker">Followers are not counted on these relays.</p> : null}
                    {card.joinedAt !== null ? <p className="page-kicker">First note {formatDay(card.joinedAt, report.heat.timezone)}</p> : null}
                  </div>
                </div>
              </div>
            </article>
            <section aria-labelledby="dashboard-charts-title">
              <div className="dashboard-chart-head">
                <div>
                  <h2 id="dashboard-charts-title">This window</h2>
                  <p className="page-kicker">Counts from the selected timeframe. Empty history means this machine has not scanned that metric yet.</p>
                </div>
                <div className="seg" role="group" aria-label="Timeframe" data-testid="dashboard-timeframe">
                  {FRAMES.map((frame) => (
                    <button
                      key={frame.id}
                      type="button"
                      aria-pressed={timeframe === frame.id}
                      data-testid={`timeframe-${frame.id}`}
                      onClick={() => setTimeframe(frame.id)}
                    >
                      {frame.label}
                    </button>
                  ))}
                </div>
              </div>
              {fresh ? <MetricsTable charts={fresh.charts} /> : <p className="sr">Loading charts</p>}
              <ul className="dashboard-stats">
                {(
                  [
                    ["Notes", report.mix.note],
                    ["Replies", report.mix.reply],
                    ["Quotes", report.mix.quote],
                    ["Reposts", report.mix.repost],
                    ["Zaps", card.zaps],
                    ["Relays", card.relays],
                  ] as const
                ).map(([label, value]) => (
                  <li key={label} className="dashboard-stat" data-testid={`dashboard-stat-${label.toLowerCase()}`}>
                    <strong>{formatCount(value)}</strong>
                    <span>{label} in this scan</span>
                  </li>
                ))}
              </ul>
            </section>
            {fresh ? <Heat heat={fresh.heat} /> : null}
            {fresh ? <Strip strip={fresh.strip} /> : null}
          </>
        ) : null}
      </div>
    </section>
  );
}

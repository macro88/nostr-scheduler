import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { EmptyState } from "@macro88/ui";
import { api } from "../api";
import { shortNpub } from "../npub";
import { usePendingSurface } from "../pending";
import { InlineError, LoadingBlock } from "../states";

const TIMEFRAMES = ["1d", "1w", "1m"] as const;
type Timeframe = (typeof TIMEFRAMES)[number];
const TIMEFRAME_LABEL: Record<Timeframe, string> = { "1d": "D", "1w": "W", "1m": "M" };
const TIMEFRAME_NAME: Record<Timeframe, string> = { "1d": "Day", "1w": "Week", "1m": "Month" };

type Candle = {
  open: number;
  high: number;
  low: number;
  close: number;
  startAt: number;
  endAt: number;
};

type MetricSeries = {
  id: string;
  label: string;
  unit: "count";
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
  notes: number;
  replies: number;
  zaps: number;
  joinedAt: number | null;
};

type StripRow = { eventId: string; excerpt: string; multiplier: number };

type DashboardReport = {
  profileId: string;
  timeframe: Timeframe;
  widgets: readonly unknown[];
  series: MetricSeries[];
  scannedAt: number;
  relayQueries: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isCount(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isInteger(value) && value >= 0;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isNullableCount(value: unknown): value is number | null {
  return value === null || isCount(value);
}

function isCandle(value: unknown): value is Candle {
  if (!isRecord(value)) return false;
  return (
    isFiniteNumber(value.open) &&
    isFiniteNumber(value.high) &&
    isFiniteNumber(value.low) &&
    isFiniteNumber(value.close) &&
    isFiniteNumber(value.startAt) &&
    isFiniteNumber(value.endAt)
  );
}

function isSeries(value: unknown): value is MetricSeries {
  if (!isRecord(value) || !Array.isArray(value.candles) || !isRecord(value.delta)) return false;
  if (typeof value.id !== "string" || typeof value.label !== "string" || value.unit !== "count") return false;
  if (!isFiniteNumber(value.delta.absolute)) return false;
  if (value.delta.percent !== null && !isFiniteNumber(value.delta.percent)) return false;
  return value.candles.every(isCandle);
}

function isCard(value: unknown): value is ProfileCard {
  if (!isRecord(value) || typeof value.npub !== "string") return false;
  return (
    isNullableString(value.name) &&
    isNullableString(value.about) &&
    isNullableString(value.picture) &&
    isNullableString(value.banner) &&
    isNullableString(value.nip05) &&
    isNullableString(value.website) &&
    isNullableCount(value.following) &&
    isNullableCount(value.followers) &&
    isCount(value.notes) &&
    isCount(value.replies) &&
    isCount(value.zaps) &&
    isNullableCount(value.joinedAt)
  );
}

function isStripRow(value: unknown): value is StripRow {
  return isRecord(value) && typeof value.eventId === "string" && typeof value.excerpt === "string" && isFiniteNumber(value.multiplier) && value.multiplier >= 0;
}

function parseReport(value: unknown): DashboardReport {
  if (!isRecord(value) || !Array.isArray(value.widgets) || !Array.isArray(value.series)) {
    throw new Error("The dashboard was unreadable.");
  }
  if (value.timeframe !== "1d" && value.timeframe !== "1w" && value.timeframe !== "1m") {
    throw new Error("The dashboard was unreadable.");
  }
  if (typeof value.profileId !== "string" || !isFiniteNumber(value.scannedAt) || !isCount(value.relayQueries)) {
    throw new Error("The dashboard was unreadable.");
  }
  const series: MetricSeries[] = [];
  for (const item of value.series) {
    if (!isSeries(item)) throw new Error("The dashboard was unreadable.");
    series.push(item);
  }
  return {
    profileId: value.profileId,
    timeframe: value.timeframe,
    widgets: value.widgets,
    series,
    scannedAt: value.scannedAt,
    relayQueries: value.relayQueries,
  };
}

function widget<T>(widgets: readonly unknown[], kind: string, read: (value: Record<string, unknown>) => T | null): T | null {
  for (const item of widgets) {
    if (!isRecord(item) || item.kind !== kind) continue;
    return read(item);
  }
  return null;
}

function signed(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${rounded > 0 ? "+" : ""}${text}`;
}

function formatDelta(delta: MetricSeries["delta"]): string {
  if (delta.percent === null) return signed(delta.absolute);
  return `${signed(delta.absolute)} (${signed(delta.percent)}%)`;
}

function formatMultiplier(value: number): string {
  return `${signed(value).replace(/^\+/, "")}×`;
}

function formatJoined(at: number): string {
  const text = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(new Date(at * 1000));
  return `Joined Nostr on ${text}`;
}

function formatBucket(at: number, timeframe: Timeframe): string {
  const date = new Date(at * 1000);
  if (timeframe === "1d") {
    return `${String(date.getUTCHours()).padStart(2, "0")}:00`;
  }
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" }).format(date);
}

function countLabel(count: number | null, singular: string, plural: string, empty: string): string {
  if (count === null) return empty;
  return `${count} ${count === 1 ? singular : plural}`;
}

function ProfileBanner({ card }: { card: ProfileCard }) {
  const [bannerFailed, setBannerFailed] = useState(false);
  const [pictureFailed, setPictureFailed] = useState(false);
  useEffect(() => {
    setBannerFailed(false);
  }, [card.banner]);
  useEffect(() => {
    setPictureFailed(false);
  }, [card.picture]);
  const letter = (card.name?.trim()[0] ?? card.npub.slice(4, 5) ?? "?").toUpperCase();
  return (
    <article className="dashboard-card" data-testid="dashboard-card">
      <div className="dashboard-banner">
        {card.banner && !bannerFailed ? (
          <img
            src={card.banner}
            alt=""
            decoding="async"
            fetchPriority="high"
            referrerPolicy="no-referrer"
            onError={() => setBannerFailed(true)}
          />
        ) : null}
      </div>
      <div className="dashboard-identity">
        {card.picture && !pictureFailed ? (
          <img
            className="dashboard-avatar"
            src={card.picture}
            alt=""
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setPictureFailed(true)}
          />
        ) : (
          <span className="dashboard-avatar dashboard-avatar-fallback" aria-hidden="true">
            {letter}
          </span>
        )}
        <div className="dashboard-name-row">
          <h2 data-testid="dashboard-name">{card.name ?? shortNpub(card.npub)}</h2>
          <p className="dashboard-follows">
            <span className="tabular">{countLabel(card.following, "following", "following", "Following unknown")}</span>
            <span className="tabular" data-testid="dashboard-followers">
              {countLabel(card.followers, "follower", "followers", "Followers unknown")}
            </span>
          </p>
        </div>
        <div className="dashboard-meta">
          {card.nip05 ? <p className="dashboard-nip05">{card.nip05}</p> : null}
          {card.joinedAt !== null ? <p className="dashboard-joined">{formatJoined(card.joinedAt)}</p> : null}
        </div>
        {card.about ? <p className="dashboard-about">{card.about}</p> : null}
        {card.website ? (
          <a className="dashboard-web" href={card.website} rel="noreferrer noopener" target="_blank">
            {card.website}
          </a>
        ) : null}
      </div>
      <ul className="dashboard-stats" aria-label="Public counts">
        <li>
          <span className="tabular">{card.notes}</span>
          <span>{card.notes === 1 ? "note" : "notes"}</span>
        </li>
        <li>
          <span className="tabular">{card.replies}</span>
          <span>{card.replies === 1 ? "reply" : "replies"}</span>
        </li>
        <li>
          <span className="tabular">{card.zaps}</span>
          <span>{card.zaps === 1 ? "zap" : "zaps"}</span>
        </li>
      </ul>
    </article>
  );
}

function CandleChart({
  series,
  volume,
  timeframe,
}: {
  series: MetricSeries;
  volume: readonly number[];
  timeframe: Timeframe;
}) {
  const candles = series.candles;
  const [active, setActive] = useState<number | null>(null);
  useEffect(() => {
    setActive(null);
  }, [series.id, timeframe, candles.length]);
  const selected = candles[active ?? candles.length - 1];
  const width = 640;
  const height = 188;
  const pad = { left: 6, right: 6, top: 10, bottom: 22 };
  const volArea = 18;
  const plotH = height - pad.top - pad.bottom - volArea;
  const plotW = width - pad.left - pad.right;
  const slot = candles.length === 0 ? plotW : plotW / candles.length;
  const bodyW = Math.max(3, Math.min(8, slot * 0.42));
  let min = Infinity;
  let max = -Infinity;
  for (const candle of candles) {
    if (candle.low < min) min = candle.low;
    if (candle.high > max) max = candle.high;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    min = 0;
    max = 1;
  }
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const y = (value: number) => pad.top + ((max - value) / (max - min)) * plotH;
  const maxVol = Math.max(1, ...volume);
  const last = candles[candles.length - 1];
  const up = last !== undefined && last.close > last.open;
  const down = last !== undefined && last.close < last.open;
  return (
    <figure className="dashboard-chart-wrap" data-testid="candle-chart">
      <div className="dashboard-tape">
        <div>
          <p className="dashboard-last tabular" data-up={up ? "true" : down ? "false" : undefined} data-testid="dashboard-last">
            {selected ? selected.close : "—"}
          </p>
          <p className="dashboard-delta tabular" data-up={series.delta.absolute > 0 ? "true" : series.delta.absolute < 0 ? "false" : undefined} data-testid="dashboard-delta">
            {formatDelta(series.delta)}
          </p>
        </div>
        {selected ? (
          <p className="dashboard-ohlc tabular" data-testid="dashboard-ohlc">
            O {selected.open} H {selected.high} L {selected.low} C {selected.close}
          </p>
        ) : (
          <p className="dashboard-ohlc">Waiting for samples.</p>
        )}
      </div>
      {candles.length === 0 ? (
        <p className="page-kicker">No candles in this window yet.</p>
      ) : (
        <svg
          className="dashboard-chart"
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`${series.label} ${formatDelta(series.delta)}`}
        >
          {[0.25, 0.5, 0.75].map((frac) => {
            const gy = pad.top + plotH * frac;
            return <line key={frac} x1={pad.left} x2={width - pad.right} y1={gy} y2={gy} className="dashboard-grid" />;
          })}
          {last ? (
            <line
              x1={pad.left}
              x2={width - pad.right}
              y1={y(last.close)}
              y2={y(last.close)}
              className="dashboard-last-line"
            />
          ) : null}
          {candles.map((candle, index) => {
            const x = pad.left + slot * (index + 0.5);
            const rising = candle.close > candle.open;
            const falling = candle.close < candle.open;
            const top = y(Math.max(candle.open, candle.close));
            const bottom = y(Math.min(candle.open, candle.close));
            const vol = volume[index] ?? 0;
            const volH = (vol / maxVol) * (volArea - 2);
            const volBase = height - pad.bottom;
            return (
              <g key={`${candle.startAt}-${index}`} className={rising ? "dashboard-up" : falling ? "dashboard-down" : "dashboard-flat"}>
                <line className="dashboard-wick" x1={x} x2={x} y1={y(candle.high)} y2={y(candle.low)} />
                <rect className="dashboard-body" x={x - bodyW / 2} y={top} width={bodyW} height={Math.max(1.5, bottom - top)} />
                <rect className="dashboard-volume" x={x - bodyW / 2} y={volBase - volH} width={bodyW} height={volH} />
                <rect
                  className="dashboard-hit"
                  x={pad.left + slot * index}
                  y={0}
                  width={slot}
                  height={height}
                  fill="none"
                  onPointerEnter={() => setActive(index)}
                  onPointerLeave={() => setActive(null)}
                />
              </g>
            );
          })}
          {candles[0] ? (
            <text x={pad.left} y={height - 6}>
              {formatBucket(candles[0].startAt, timeframe)}
            </text>
          ) : null}
          {candles[Math.floor(candles.length / 2)] ? (
            <text x={width / 2} y={height - 6} textAnchor="middle">
              {formatBucket(candles[Math.floor(candles.length / 2)]?.startAt ?? 0, timeframe)}
            </text>
          ) : null}
          {last ? (
            <text x={width - pad.right} y={height - 6} textAnchor="end">
              {formatBucket(last.startAt, timeframe)}
            </text>
          ) : null}
        </svg>
      )}
    </figure>
  );
}

export function Dashboard({ profileId }: { profileId: string }) {
  const [timeframe, setTimeframe] = useState<Timeframe>("1w");
  const [metricId, setMetricId] = useState<string | null>(null);
  const reportQuery = useQuery({
    queryKey: ["dashboard", profileId, timeframe],
    queryFn: async () =>
      parseReport(await api<unknown>(`/api/dashboard?profileId=${encodeURIComponent(profileId)}&timeframe=${timeframe}`)),
    placeholderData: keepPreviousData,
  });
  const report = reportQuery.data;
  const surface = usePendingSurface(reportQuery.isPending && !reportQuery.data);
  const card = report ? widget(report.widgets, "profile-card", (value) => (isCard(value.card) ? value.card : null)) : null;
  const pulse = report
    ? widget(report.widgets, "queue-pulse", (value) =>
        isCount(value.drafts) && isCount(value.unsigned) && isCount(value.queued) && isCount(value.sent7d)
          ? { drafts: value.drafts, unsigned: value.unsigned, queued: value.queued, sent7d: value.sent7d }
          : null,
      )
    : null;
  const strip = report
    ? widget(report.widgets, "performance-strip", (value) => {
        if (!Array.isArray(value.top) || !Array.isArray(value.bottom)) return null;
        if (!value.top.every(isStripRow) || !value.bottom.every(isStripRow)) return null;
        return { top: value.top as StripRow[], bottom: value.bottom as StripRow[] };
      })
    : null;
  const hours = report
    ? widget(report.widgets, "hour-heat", (value) => {
        if (!Array.isArray(value.hours) || value.hours.length !== 24) return null;
        const rows: { hour: number; posts: number; engagement: number }[] = [];
        for (const row of value.hours) {
          if (!isRecord(row) || !isCount(row.hour) || row.hour > 23 || !isCount(row.posts) || !isCount(row.engagement)) return null;
          rows.push({ hour: row.hour, posts: row.posts, engagement: row.engagement });
        }
        return rows;
      })
    : null;
  const series = report?.series ?? [];
  const selected = series.find((item) => item.id === metricId) ?? series[0];
  const notes = series.find((item) => item.id === "notes");
  const volume = useMemo(() => {
    if (!selected) return [];
    if (notes && notes.candles.length === selected.candles.length) {
      return notes.candles.map((candle) => Math.max(0, candle.close - candle.open));
    }
    return selected.candles.map((candle) => Math.max(0, candle.close - candle.open));
  }, [notes, selected]);
  const maxHeat = hours ? Math.max(1, ...hours.map((row) => row.posts + row.engagement)) : 1;

  return (
    <section data-testid="dashboard" aria-label="Dashboard">
      <div className="page-head compact">
        <div className="title-row">
          <h1 id="section-title" tabIndex={-1}>
            Dashboard
          </h1>
          <p className="page-kicker">Loaded profile. Read-only.</p>
        </div>
        <div className="toolbar">
          <div className="seg" role="group" aria-label="Timeframe" data-testid="timeframe">
            {TIMEFRAMES.map((choice) => (
              <button
                key={choice}
                type="button"
                aria-pressed={timeframe === choice}
                aria-label={TIMEFRAME_NAME[choice]}
                data-testid={`timeframe-${choice}`}
                onClick={() => setTimeframe(choice)}
              >
                {TIMEFRAME_LABEL[choice]}
              </button>
            ))}
          </div>
        </div>
      </div>
      {reportQuery.isPending && !reportQuery.data && !surface.loading ? <p className="sr">Loading dashboard</p> : null}
      <LoadingBlock pending={surface.loading} label="Loading dashboard" />
      {reportQuery.isError ? <InlineError error={reportQuery.error} fallback="Your dashboard could not be loaded. Try again." /> : null}
      {surface.ready && !reportQuery.isError && report && !card ? (
        <div data-testid="empty">
          <EmptyState title="No public profile on your relays yet." />
        </div>
      ) : null}
      {report && !reportQuery.isError && card ? (
        <>
          <ProfileBanner card={card} />
          <section className="dashboard-market" aria-label="Metric candles">
            {series.length > 1 ? (
              <div className="dashboard-metrics" role="group" aria-label="Metric">
                {series.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="dashboard-metric"
                    aria-pressed={(selected?.id ?? "") === item.id}
                    data-testid={`metric-${item.id}`}
                    onClick={() => setMetricId(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            ) : null}
            {selected ? <CandleChart series={selected} volume={volume} timeframe={report.timeframe} /> : null}
          </section>
          <div className="dashboard-widgets">
            {pulse ? (
              <section className="dashboard-panel" data-testid="queue-pulse" aria-label="Queue">
                <h2>Queue</h2>
                <ul className="dashboard-pulse">
                  <li>
                    <span className="tabular">{pulse.drafts}</span> drafts
                  </li>
                  <li>
                    <span className="tabular">{pulse.unsigned}</span> unsigned
                  </li>
                  <li>
                    <span className="tabular">{pulse.queued}</span> queued
                  </li>
                  <li>
                    <span className="tabular">{pulse.sent7d}</span> sent 7d
                  </li>
                </ul>
              </section>
            ) : null}
            {strip ? (
              <section className="dashboard-panel" data-testid="performance-strip" aria-label="Performance">
                <h2>Performance</h2>
                <div className="dashboard-strip">
                  <div>
                    <h3>Do more</h3>
                    {strip.top.length === 0 ? <p className="page-kicker">No top notes yet.</p> : null}
                    <ul>
                      {strip.top.map((row) => (
                        <li key={row.eventId}>
                          <span className="tabular">{formatMultiplier(row.multiplier)}</span>
                          <span>{row.excerpt || "Untitled note"}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <h3>Do less</h3>
                    {strip.bottom.length === 0 ? <p className="page-kicker">No bottom notes yet.</p> : null}
                    <ul>
                      {strip.bottom.map((row) => (
                        <li key={row.eventId}>
                          <span className="tabular">{formatMultiplier(row.multiplier)}</span>
                          <span>{row.excerpt || "Untitled note"}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </section>
            ) : null}
          </div>
          {hours ? (
            <section className="dashboard-panel" data-testid="hour-heat" aria-label="Hour heat">
              <h2>Hour heat</h2>
              <ol className="dashboard-heat">
                {hours.map((row) => {
                  const weight = (row.posts + row.engagement) / maxHeat;
                  return (
                    <li key={row.hour} title={`${String(row.hour).padStart(2, "0")}:00, ${row.posts} posts, ${row.engagement} engagement`}>
                      <span
                        className="dashboard-heat-cell"
                        style={{ "--heat": String(weight) } as CSSProperties}
                      />
                      <span className="dashboard-heat-label tabular">{String(row.hour).padStart(2, "0")}</span>
                      <span className="sr">{`${String(row.hour).padStart(2, "0")}:00, ${row.posts} posts, ${row.engagement} engagement`}</span>
                    </li>
                  );
                })}
              </ol>
            </section>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

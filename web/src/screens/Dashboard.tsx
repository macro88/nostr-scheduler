import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { EmptyState } from "@macro88/ui";
import { api } from "../api";
import { shortNpub } from "../npub";
import { usePendingSurface } from "../pending";
import { InlineError, LoadingBlock } from "../states";

type Timeframe = "1d" | "1w" | "1m";

type Candle = {
  open: number;
  high: number;
  low: number;
  close: number;
  startAt: number;
  endAt: number;
};

type MetricId = "followers" | "following" | "notes" | "replies" | "engagement" | "zaps";

type MetricSeries = {
  id: MetricId;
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
  joinedAt: number | null;
};

type DashboardReport = {
  profileId: string;
  timeframe: Timeframe;
  series: MetricSeries[];
  widgets: unknown[];
  scannedAt: number;
  relayQueries: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseCandle(value: unknown): Candle | null {
  if (!isRecord(value)) return null;
  const fields = ["open", "high", "low", "close", "startAt", "endAt"] as const;
  for (const field of fields) {
    if (typeof value[field] !== "number" || !Number.isFinite(value[field])) return null;
  }
  return value as Candle;
}

function parseSeries(value: unknown): MetricSeries | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.label !== "string") return null;
  if (!Array.isArray(value.candles) || !isRecord(value.delta)) return null;
  const candles: Candle[] = [];
  for (const candle of value.candles) {
    const row = parseCandle(candle);
    if (!row) return null;
    candles.push(row);
  }
  const absolute = value.delta.absolute;
  const percent = value.delta.percent;
  if (typeof absolute !== "number" || (percent !== null && typeof percent !== "number")) return null;
  return {
    id: value.id as MetricId,
    label: value.label,
    unit: "count",
    candles,
    delta: { absolute, percent },
  };
}

function parseCard(value: unknown): ProfileCard | null {
  if (!isRecord(value) || typeof value.npub !== "string" || typeof value.notes !== "number") return null;
  const nullableString = (field: unknown) => (field === null || typeof field === "string" ? field : null);
  const nullableCount = (field: unknown) => (field === null || (typeof field === "number" && Number.isFinite(field)) ? field : null);
  return {
    name: nullableString(value.name),
    about: nullableString(value.about),
    picture: nullableString(value.picture),
    banner: nullableString(value.banner),
    nip05: nullableString(value.nip05),
    website: nullableString(value.website),
    npub: value.npub,
    following: nullableCount(value.following),
    followers: nullableCount(value.followers),
    notes: value.notes,
    joinedAt: nullableCount(value.joinedAt),
  };
}

function parseReport(value: unknown): DashboardReport {
  if (!isRecord(value) || !Array.isArray(value.series) || !Array.isArray(value.widgets)) {
    throw new Error("The dashboard was unreadable.");
  }
  const series: MetricSeries[] = [];
  for (const row of value.series) {
    const parsed = parseSeries(row);
    if (!parsed) throw new Error("The dashboard was unreadable.");
    series.push(parsed);
  }
  return {
    profileId: String(value.profileId ?? ""),
    timeframe: value.timeframe === "1w" || value.timeframe === "1m" ? value.timeframe : "1d",
    series,
    widgets: value.widgets,
    scannedAt: Number(value.scannedAt ?? 0),
    relayQueries: Number(value.relayQueries ?? 0),
  };
}

function widgetOf<T>(widgets: unknown[], kind: string, pick: (row: Record<string, unknown>) => T | null): T | null {
  for (const widget of widgets) {
    if (!isRecord(widget) || widget.kind !== kind) continue;
    const picked = pick(widget);
    if (picked) return picked;
  }
  return null;
}

function formatDelta(delta: { absolute: number; percent: number | null }): string {
  const sign = delta.absolute > 0 ? "+" : "";
  const count = `${sign}${delta.absolute}`;
  if (delta.percent === null) return count;
  const pct = Math.round(delta.percent * 10) / 10;
  return `${count} (${pct > 0 ? "+" : ""}${pct}%)`;
}

function formatJoined(at: number | null): string | null {
  if (at === null) return null;
  return new Date(at * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function CandleChart({ series, width, height }: { series: MetricSeries; width: number; height: number }) {
  const pad = 6;
  const candles = series.candles;
  if (candles.length === 0) {
    return (
      <svg className="dashboard-candles" width={width} height={height} role="img" aria-label={`${series.label} chart`}>
        <text x={width / 2} y={height / 2} textAnchor="middle" className="dashboard-candles-empty">
          History builds as you revisit
        </text>
      </svg>
    );
  }
  const lows = candles.map((row) => row.low);
  const highs = candles.map((row) => row.high);
  const min = Math.min(...lows);
  const max = Math.max(...highs, min + 1);
  const span = max - min;
  const slot = (width - pad * 2) / candles.length;
  const body = Math.max(2, slot * 0.55);
  return (
    <svg className="dashboard-candles" width={width} height={height} role="img" aria-label={`${series.label} chart`}>
      {candles.map((candle, index) => {
        const center = pad + index * slot + slot / 2;
        const scale = (value: number) => pad + (height - pad * 2) * (1 - (value - min) / span);
        const yHigh = scale(candle.high);
        const yLow = scale(candle.low);
        const yOpen = scale(candle.open);
        const yClose = scale(candle.close);
        const up = candle.close >= candle.open;
        const top = Math.min(yOpen, yClose);
        const bottom = Math.max(yOpen, yClose);
        const h = Math.max(1, bottom - top);
        return (
          <g key={`${candle.startAt}-${index}`}>
            <line className="dashboard-wick" x1={center} x2={center} y1={yHigh} y2={yLow} />
            <rect
              className={up ? "dashboard-body-up" : "dashboard-body-down"}
              x={center - body / 2}
              y={top}
              width={body}
              height={h}
              rx={1}
            />
          </g>
        );
      })}
    </svg>
  );
}

function MetricPicker({
  series,
  active,
  onPick,
}: {
  series: MetricSeries[];
  active: MetricId;
  onPick: (id: MetricId) => void;
}) {
  return (
    <div className="dashboard-metric-tabs" role="tablist" aria-label="Metrics">
      {series.map((row) => (
        <button
          key={row.id}
          type="button"
          role="tab"
          aria-selected={row.id === active}
          className={row.id === active ? "dashboard-metric-tab is-active" : "dashboard-metric-tab"}
          onClick={() => onPick(row.id)}
        >
          {row.label}
        </button>
      ))}
    </div>
  );
}

export function Dashboard({ profileId }: { profileId: string }) {
  const [timeframe, setTimeframe] = useState<Timeframe>("1d");
  const [metric, setMetric] = useState<MetricId>("following");
  const report = useQuery({
    queryKey: ["dashboard", profileId, timeframe],
    queryFn: async () => parseReport(await api<unknown>(`/api/dashboard?profileId=${profileId}&timeframe=${timeframe}`)),
    enabled: Boolean(profileId),
  });

  const surface = usePendingSurface(report.isFetching && !report.data);

  useEffect(() => {
    if (!report.data?.series.length) return;
    if (!report.data.series.some((row) => row.id === metric)) {
      setMetric(report.data.series[0]!.id);
    }
  }, [metric, report.data?.series]);

  if (report.isPending && !report.data) {
    return (
      <section className="desk dashboard-desk">
        <LoadingBlock pending={surface.loading} label="Loading dashboard" />
      </section>
    );
  }

  if (!report.data) {
    return (
      <section className="desk dashboard-desk">
        <EmptyState title="No dashboard yet." />
      </section>
    );
  }

  const data = report.data;
  const card = widgetOf(data.widgets, "profile-card", (row) => parseCard(row.card));
  const mix = widgetOf(data.widgets, "post-mix", (row) => (isRecord(row.mix) ? (row.mix as { note: number; reply: number; quote: number; repost: number }) : null));
  const pulse = widgetOf(data.widgets, "queue-pulse", (row) =>
    isRecord(row)
      ? {
          drafts: Number(row.drafts ?? 0),
          unsigned: Number(row.unsigned ?? 0),
          queued: Number(row.queued ?? 0),
          sent7d: Number(row.sent7d ?? 0),
        }
      : null,
  );
  const cadence = widgetOf(data.widgets, "cadence", (row) =>
    isRecord(row)
      ? { postsPerWeek: row.postsPerWeek as number | null, medianGapSeconds: row.medianGapSeconds as number | null }
      : null,
  );
  const activeSeries = data.series.find((row) => row.id === metric) ?? data.series[0];

  return (
    <section className="desk dashboard-desk" aria-labelledby="section-title">
      <LoadingBlock pending={surface.loading} label="Refreshing dashboard" />
      {report.isError ? <InlineError error={report.error} fallback="The dashboard could not be loaded." /> : null}
      <h1 id="section-title" className="sr">
        Dashboard
      </h1>
      {card ? (
        <article className="dashboard-profile" data-testid="dashboard-profile-card">
          <div
            className="dashboard-banner"
            style={card.banner ? { backgroundImage: `url(${card.banner})` } : undefined}
            aria-hidden="true"
          />
          <div className="dashboard-profile-body">
            <div className="dashboard-avatar-wrap">
              {card.picture ? (
                <img className="dashboard-avatar" src={card.picture} alt="" width={96} height={96} />
              ) : (
                <div className="dashboard-avatar dashboard-avatar-fallback" aria-hidden="true">
                  {(card.name?.trim()[0] ?? shortNpub(card.npub)[0] ?? "?").toUpperCase()}
                </div>
              )}
            </div>
            <div className="dashboard-identity">
              <div className="dashboard-name-row">
                <h2 className="dashboard-name">{card.name ?? "Unnamed"}</h2>
                {card.nip05 ? <span className="dashboard-verified" title={card.nip05} aria-label="NIP-05 verified" /> : null}
              </div>
              <p className="dashboard-handle mono">{card.nip05 ?? shortNpub(card.npub)}</p>
              {card.about ? <p className="dashboard-about">{card.about}</p> : null}
              {card.website ? (
                <a className="dashboard-link" href={card.website} target="_blank" rel="noreferrer">
                  {card.website.replace(/^https?:\/\//, "")}
                </a>
              ) : null}
            </div>
            <dl className="dashboard-counts">
              <div>
                <dt>Following</dt>
                <dd className="tabular">{card.following ?? "—"}</dd>
              </div>
              <div>
                <dt>Followers</dt>
                <dd className="tabular">{card.followers ?? "—"}</dd>
              </div>
              <div>
                <dt>Notes</dt>
                <dd className="tabular">{card.notes}</dd>
              </div>
              {formatJoined(card.joinedAt) ? (
                <div className="dashboard-joined">
                  <dt>Joined</dt>
                  <dd>{formatJoined(card.joinedAt)}</dd>
                </div>
              ) : null}
            </dl>
          </div>
        </article>
      ) : null}

      <div className="dashboard-metrics" data-testid="dashboard-metrics">
        <div className="dashboard-toolbar">
          <div className="dashboard-timeframe" role="tablist" aria-label="Timeframe">
            {(["1d", "1w", "1m"] as const).map((choice) => (
              <button
                key={choice}
                type="button"
                role="tab"
                data-testid={`dashboard-timeframe-${choice}`}
                aria-selected={timeframe === choice}
                className={timeframe === choice ? "dashboard-timeframe-btn is-active" : "dashboard-timeframe-btn"}
                onClick={() => setTimeframe(choice)}
              >
                {choice === "1d" ? "1D" : choice === "1w" ? "1W" : "1M"}
              </button>
            ))}
          </div>
          {data.series.length > 0 ? (
            <MetricPicker
              series={data.series}
              active={activeSeries?.id ?? metric}
              onPick={(id) => setMetric(id)}
            />
          ) : null}
        </div>
        {activeSeries ? (
          <ChartPanel
            blocked={surface.loading}
            header={
              <>
                <h3 className="dashboard-chart-title">{activeSeries.label}</h3>
                <p className="dashboard-chart-delta tabular">{formatDelta(activeSeries.delta)}</p>
              </>
            }
            chart={<CandleChart series={activeSeries} width={640} height={120} />}
          />
        ) : null}
      </div>

      <div className="dashboard-widgets">
        {pulse ? (
          <section className="dashboard-widget dashboard-queue" data-testid="dashboard-queue-pulse">
            <h3>Queue pulse</h3>
            <ul>
              <li>
                <span>Drafts</span>
                <strong className="tabular">{pulse.drafts}</strong>
              </li>
              <li>
                <span>Unsigned</span>
                <strong className="tabular">{pulse.unsigned}</strong>
              </li>
              <li>
                <span>Queued</span>
                <strong className="tabular">{pulse.queued}</strong>
              </li>
              <li>
                <span>Sent (7d)</span>
                <strong className="tabular">{pulse.sent7d}</strong>
              </li>
            </ul>
          </section>
        ) : null}
        {mix ? (
          <section className="dashboard-widget dashboard-mix">
            <h3>Post mix</h3>
            <ul>
              <li>
                Notes <strong className="tabular">{mix.note}</strong>
              </li>
              <li>
                Replies <strong className="tabular">{mix.reply}</strong>
              </li>
              <li>
                Quotes <strong className="tabular">{mix.quote}</strong>
              </li>
              <li>
                Reposts <strong className="tabular">{mix.repost}</strong>
              </li>
            </ul>
          </section>
        ) : null}
        {cadence ? (
          <section className="dashboard-widget dashboard-cadence">
            <h3>Cadence</h3>
            <p className="tabular">
              {cadence.postsPerWeek !== null ? `${cadence.postsPerWeek.toFixed(1)} posts/week` : "Not enough history"}
            </p>
            {cadence.medianGapSeconds !== null ? (
              <p className="support">Median gap {Math.round(cadence.medianGapSeconds / 3600)}h</p>
            ) : null}
          </section>
        ) : null}
      </div>
    </section>
  );
}

function ChartPanel({
  blocked,
  header,
  chart,
}: {
  blocked: boolean;
  header: ReactNode;
  chart: ReactNode;
}) {
  return (
    <div className={`dashboard-chart-panel${blocked ? " is-pending" : ""}`} data-testid="dashboard-candle-chart">
      <div className="dashboard-chart-head">{header}</div>
      {chart}
    </div>
  );
}
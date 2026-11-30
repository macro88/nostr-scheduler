import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { InputError, type ProfileId, type ResearchId, type UnixSeconds } from "../domain/brand.ts";
import { parseResearchRecord, type ResearchRecord } from "../domain/research.ts";
import { isMetricId, type MetricId } from "./candles.ts";

export type MetricSnapshot = {
  readonly profileId: string;
  readonly metricId: MetricId;
  readonly value: number;
  readonly capturedAt: number;
};

export class ResearchStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA busy_timeout = 3000");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS research_records (
        id TEXT PRIMARY KEY,
        profile_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        body_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS research_records_profile ON research_records (profile_id);
      CREATE TABLE IF NOT EXISTS metric_snapshots (
        profile_id TEXT NOT NULL,
        metric_id TEXT NOT NULL,
        value REAL NOT NULL,
        captured_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS metric_snapshots_lookup
        ON metric_snapshots (profile_id, metric_id, captured_at);
    `);
  }

  close(): void {
    this.db.close();
  }

  insertFixture(value: unknown): ResearchRecord {
    const record = parseResearchRecord(value);
    this.write(record, "insert");
    return record;
  }

  put(value: unknown): ResearchRecord {
    const record = parseResearchRecord(value);
    this.write(record, "replace");
    return record;
  }

  delete(id: ResearchId): void {
    this.db.prepare("DELETE FROM research_records WHERE id = ?").run(id);
  }

  get(id: ResearchId): ResearchRecord {
    const row = this.db.prepare("SELECT body_json FROM research_records WHERE id = ?").get(id);
    if (row === undefined || typeof row !== "object" || row === null) throw new InputError("id", "no research record");
    const body = "body_json" in row ? row.body_json : undefined;
    if (typeof body !== "string") throw new InputError("id", "no research record");
    const parsed: unknown = JSON.parse(body);
    return parseResearchRecord(parsed);
  }

  markRemixed(id: ResearchId, at: UnixSeconds): ResearchRecord {
    const current = this.get(id);
    if (current.remixedAt !== undefined) return current;
    const next = { ...current, remixedAt: at };
    this.db.prepare("UPDATE research_records SET body_json = ? WHERE id = ?").run(JSON.stringify(next), id);
    return next;
  }

  private write(record: ResearchRecord, mode: "insert" | "replace"): void {
    const sql =
      mode === "insert"
        ? "INSERT INTO research_records (id, profile_id, kind, body_json) VALUES (?, ?, ?, ?)"
        : `INSERT INTO research_records (id, profile_id, kind, body_json) VALUES (?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             profile_id = excluded.profile_id,
             kind = excluded.kind,
             body_json = excluded.body_json`;
    this.db.prepare(sql).run(record.id, record.profileId, record.kind, JSON.stringify(record));
  }

  captureMetric(profileId: ProfileId, metricId: MetricId, value: number, capturedAt: UnixSeconds): void {
    if (!Number.isFinite(value)) throw new InputError("value", "expected a finite metric value");
    const last = this.db
      .prepare(
        "SELECT value, captured_at FROM metric_snapshots WHERE profile_id = ? AND metric_id = ? ORDER BY captured_at DESC LIMIT 1",
      )
      .get(profileId, metricId);
    if (last && typeof last === "object") {
      const record = last as { value: unknown; captured_at: unknown };
      const previous = Number(record.value);
      const at = Number(record.captured_at);
      if (previous === value && Number.isFinite(at) && Math.floor(at / 3_600) === Math.floor(capturedAt / 3_600)) {
        return;
      }
    }
    this.db
      .prepare("INSERT INTO metric_snapshots (profile_id, metric_id, value, captured_at) VALUES (?, ?, ?, ?)")
      .run(profileId, metricId, value, capturedAt);
  }

  insertMetricFixture(snapshot: MetricSnapshot): MetricSnapshot {
    if (!Number.isFinite(snapshot.value) || !Number.isFinite(snapshot.capturedAt)) {
      throw new InputError("value", "expected a finite metric snapshot");
    }
    this.db
      .prepare("INSERT INTO metric_snapshots (profile_id, metric_id, value, captured_at) VALUES (?, ?, ?, ?)")
      .run(snapshot.profileId, snapshot.metricId, snapshot.value, snapshot.capturedAt);
    return snapshot;
  }

  listMetrics(profileId: ProfileId, metricId: MetricId, since: number): MetricSnapshot[] {
    const rows = this.db
      .prepare(
        "SELECT profile_id, metric_id, value, captured_at FROM metric_snapshots WHERE profile_id = ? AND metric_id = ? AND captured_at >= ? ORDER BY captured_at ASC",
      )
      .all(profileId, metricId, since);
    return rows.map((row) => snapshotOf(row));
  }

  list(profileId?: ProfileId): ResearchRecord[] {
    const rows = profileId
      ? this.db.prepare("SELECT body_json FROM research_records WHERE profile_id = ? ORDER BY id").all(profileId)
      : this.db.prepare("SELECT body_json FROM research_records ORDER BY id").all();
    return rows.map((row) => {
      const body = row.body_json;
      if (typeof body !== "string") throw new Error("stored research record is unreadable");
      const parsed: unknown = JSON.parse(body);
      return parseResearchRecord(parsed);
    });
  }
}

function snapshotOf(row: unknown): MetricSnapshot {
  if (typeof row !== "object" || row === null) throw new Error("stored metric snapshot is unreadable");
  const record = row as Record<string, unknown>;
  const metricId = record.metric_id;
  if (typeof record.profile_id !== "string" || typeof metricId !== "string" || !isMetricId(metricId)) {
    throw new Error("stored metric snapshot is unreadable");
  }
  const value = Number(record.value);
  const capturedAt = Number(record.captured_at);
  if (!Number.isFinite(value) || !Number.isFinite(capturedAt)) throw new Error("stored metric snapshot is unreadable");
  return { profileId: record.profile_id, metricId, value, capturedAt };
}

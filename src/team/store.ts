import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { assertValueHasNoPrivateKey } from "../domain/private-key.ts";
import { readPublicHost } from "../http/public-host.ts";
import { parseTeamReport, TEAM_LOG_LINES, TEAM_ROLES, teamView, type TeamReport, type TeamView } from "../domain/team.ts";
import type { Profile, UnixSeconds } from "../domain/types.ts";

const cliPath = fileURLToPath(new URL("../cli/main.ts", import.meta.url));

type Row = { role: string; state: string; line: string; agent: string | null; at_seconds: number };

export class TeamStore {
  private readonly db: DatabaseSync;
  private readonly connect: string;
  private seenVersion: number;

  constructor(dataDir: string) {
    const dir = resolve(dataDir);
    mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(join(dir, "team.sqlite"));
    this.db.exec("PRAGMA busy_timeout = 3000");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS team_reports (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        profile_id TEXT NOT NULL,
        role TEXT NOT NULL,
        state TEXT NOT NULL,
        line TEXT NOT NULL,
        agent TEXT,
        at_seconds INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS team_reports_role ON team_reports (profile_id, role, seq);
    `);
    const configured = process.env.NOSTR_SCHEDULER_MCP_CONNECT?.trim() ?? "";
    if (configured.length > 0) {
      this.connect = configured;
    } else {
      const publicHost = readPublicHost(process.env.NOSTR_SCHEDULER_PUBLIC_HOST);
      this.connect = publicHost ? `https://${publicHost}/mcp` : `node ${cliPath} mcp --data ${dir}`;
    }
    this.seenVersion = this.dataVersion();
  }

  close(): void {
    this.db.close();
  }

  report(profile: Profile, raw: Record<string, unknown>, at: UnixSeconds): TeamReport {
    assertValueHasNoPrivateKey(raw);
    if (raw.suggesterId !== profile.suggesterId) throw new Error("this profile has a different suggester");
    const report: TeamReport = { ...parseTeamReport(raw), at };
    const agent = report.agent ?? null;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const newest = this.db
        .prepare("SELECT seq, state, line, agent FROM team_reports WHERE profile_id = ? AND role = ? ORDER BY seq DESC LIMIT 1")
        .get(profile.id, report.role) as { seq: number; state: string; line: string; agent: string | null } | undefined;
      if (newest && newest.state === report.state && newest.line === report.line && newest.agent === agent) {
        this.db.prepare("UPDATE team_reports SET at_seconds = ? WHERE seq = ?").run(at, newest.seq);
      } else {
        this.db
          .prepare("INSERT INTO team_reports (profile_id, role, state, line, agent, at_seconds) VALUES (?, ?, ?, ?, ?, ?)")
          .run(profile.id, report.role, report.state, report.line, agent, at);
        this.db
          .prepare(
            `DELETE FROM team_reports WHERE profile_id = ? AND role = ? AND seq NOT IN (
               SELECT seq FROM team_reports WHERE profile_id = ? AND role = ? ORDER BY seq DESC LIMIT ?
             )`,
          )
          .run(profile.id, report.role, profile.id, report.role, TEAM_LOG_LINES);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return report;
  }

  view(profile: Profile, now: UnixSeconds): TeamView {
    const rows = this.db
      .prepare("SELECT role, state, line, agent, at_seconds FROM team_reports WHERE profile_id = ? ORDER BY seq DESC")
      .all(profile.id) as Row[];
    const reports = rows
      .filter((row) => TEAM_ROLES.some((role) => role.id === row.role))
      .map((row) => ({ ...parseTeamReport(row), at: row.at_seconds }));
    return teamView({ profileId: profile.id, suggesterId: profile.suggesterId, connect: this.connect, reports, now });
  }

  changedElsewhere(): boolean {
    const version = this.dataVersion();
    if (version === this.seenVersion) return false;
    this.seenVersion = version;
    return true;
  }

  private dataVersion(): number {
    const row = this.db.prepare("PRAGMA data_version").get() as { data_version: number };
    return row.data_version;
  }
}

import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket, type RawData } from "ws";
import { describe, expect, test } from "vitest";
import { unixSeconds } from "../src/domain/brand.ts";
import type { RawEvent } from "../src/domain/event.ts";
import { createApp } from "../src/http/app.ts";
import { createMockSigner } from "../src/mock-signer/index.ts";
import type { DashboardReport, MetricSeries } from "../src/research/dashboard.ts";
import { LocalRelay } from "../src/test-relay/relay.ts";

const mode = { NOSTR_SCHEDULER_MODE: "test" };
const secret = "nsec1notarealkeyxxxxxxxx";
const example = readFileSync(new URL("../examples/criteria/example-profile.md", import.meta.url), "utf8");
const foreign = "ab".repeat(32);

function textOf(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  return data.toString("utf8");
}

function writeProfile(dir: string, signer: ReturnType<typeof createMockSigner>, relay: string) {
  mkdirSync(join(dir, "criteria"), { recursive: true });
  writeFileSync(join(dir, "criteria", "demo.md"), example.replace("profile_id: example", "profile_id: demo"));
  writeFileSync(
    join(dir, "profiles.yaml"),
    [
      "profiles:",
      "  - id: demo",
      "    label: Demo",
      `    npub: ${signer.npub}`,
      `    pubkey: ${signer.pubkey}`,
      "    suggester_id: demo-suggester",
      "    signer:",
      "      kind: mock",
      "    relays:",
      `      - ${relay}`,
      "    read_nip65: false",
      "    criteria_path: criteria/demo.md",
      "",
    ].join("\n"),
  );
}

async function publishMany(url: string, events: readonly RawEvent[]): Promise<void> {
  const ws = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", () => reject(new Error("relay publish failed to connect")));
  });
  await new Promise<void>((resolve, reject) => {
    let pending = events.length;
    const timer = setTimeout(() => reject(new Error(`relay accepted ${events.length - pending} of ${events.length}`)), 15_000);
    ws.on("message", (data) => {
      let message: unknown;
      try {
        message = JSON.parse(textOf(data));
      } catch {
        return;
      }
      if (!Array.isArray(message) || message[0] !== "OK") return;
      if (message[2] !== true) {
        clearTimeout(timer);
        reject(new Error(`relay refused ${String(message[1])}`));
        return;
      }
      pending -= 1;
      if (pending === 0) {
        clearTimeout(timer);
        resolve();
      }
    });
    for (const event of events) ws.send(JSON.stringify(["EVENT", event]));
  });
  ws.close();
}

async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return address.port;
}

async function authed(app: ReturnType<typeof createApp>["app"]) {
  const opened = await app.request("http://127.0.0.1:4173/api/session", { headers: { host: "127.0.0.1:4173" } });
  const body = (await opened.json()) as { token: string };
  const cookie = opened.headers.get("set-cookie")?.split(";")[0] ?? "";
  const headers = {
    host: "127.0.0.1:4173",
    origin: "http://127.0.0.1:4173",
    cookie,
    "x-csrf-token": body.token,
    "content-type": "application/json",
  };
  return {
    headers,
    post: (path: string, payload: unknown) =>
      app.request(`http://127.0.0.1:4173${path}`, { method: "POST", headers, body: JSON.stringify(payload) }),
    get: (path: string) => app.request(`http://127.0.0.1:4173${path}`, { headers: { host: headers.host, cookie } }),
  };
}

function series(report: DashboardReport, id: string): MetricSeries {
  const found = report.series.find((item) => item.id === id);
  if (!found) throw new Error(`missing ${id}`);
  return found;
}

function widget<T extends DashboardReport["widgets"][number]["kind"]>(
  report: DashboardReport,
  kind: T,
): Extract<DashboardReport["widgets"][number], { kind: T }> {
  const found = report.widgets.find((item): item is Extract<DashboardReport["widgets"][number], { kind: T }> => item.kind === kind);
  if (!found) throw new Error(`missing ${kind}`);
  return found;
}

describe("dashboard api", () => {
  test("reads the loaded profile, event candles, and the local queue", async () => {
    const relay = new LocalRelay();
    const url = await relay.start();
    const dir = mkdtempSync(join(tmpdir(), "dashboard-api-"));
    const operator = createMockSigner(mode);
    const reactor = createMockSigner(mode);
    const follower = createMockSigner(mode);
    writeProfile(dir, operator, url);
    let clock = 1_700_000_000;
    const at = (offset: number) => unixSeconds(clock + offset);
    const hot = operator.signFixture({ kind: 1, created_at: at(-1_000), tags: [], content: "hot note" });
    try {
      await publishMany(url, [
        operator.signFixture({
          kind: 0,
          created_at: at(-20),
          tags: [],
          content: JSON.stringify({
            display_name: "Ada Lovelace",
            about: "Public notes about relays.",
            picture: "https://images.example/a.png",
            banner: "https://images.example/b.png",
            nip05: "ada@exosquare.com",
            website: "https://example.com/ada",
          }),
        }),
        operator.signFixture({
          kind: 3,
          created_at: at(-15),
          tags: [["p", reactor.pubkey]],
          content: "",
        }),
        follower.signFixture({
          kind: 3,
          created_at: at(-14),
          tags: [["p", operator.pubkey]],
          content: "",
        }),
        operator.signFixture({ kind: 1, created_at: at(-5_000), tags: [], content: `quiet ${secret}` }),
        operator.signFixture({ kind: 1, created_at: at(-4_000), tags: [], content: "quiet two" }),
        operator.signFixture({ kind: 1, created_at: at(-3_000), tags: [], content: "quiet three" }),
        operator.signFixture({ kind: 1, created_at: at(-2_000), tags: [], content: "quiet four" }),
        hot,
        operator.signFixture({ kind: 1, created_at: at(-900), tags: [["e", foreign, "", "reply"]], content: "a reply elsewhere" }),
        operator.signFixture({ kind: 1, created_at: at(-800), tags: [["q", foreign]], content: "a quoted note" }),
        operator.signFixture({ kind: 6, created_at: at(-700), tags: [["e", foreign]], content: "a repost" }),
        reactor.signFixture({ kind: 7, created_at: at(-600), tags: [["e", hot.id]], content: "+" }),
      ]);
    } catch (error) {
      await relay.stop();
      throw error;
    }

    const { app, close, research } = createApp({ dataDir: dir, now: () => unixSeconds(clock) });
    try {
      const api = await authed(app);
      expect((await api.get("/api/dashboard")).status).toBe(400);
      expect((await api.get("/api/dashboard?profileId=demo&timeframe=1y")).status).toBe(400);
      const draft = await api.post("/api/drafts", {
        profileId: "demo",
        draft: { type: "note", content: "Local draft for the queue.", proposedFireAt: clock + 3600 },
      });
      expect(draft.status).toBe(200);
      const suggested = await api.post("/api/suggestions", {
        profileId: "demo",
        rationale: "because",
        draft: { type: "note", content: "A suggested note.", proposedFireAt: clock + 7200 },
      });
      expect(suggested.status).toBe(200);

      const first = await api.get("/api/dashboard?profileId=demo");
      expect(first.status).toBe(200);
      const again = await api.get("/api/dashboard?profileId=demo");
      expect(again.status).toBe(200);
      const report = (await again.json()) as DashboardReport;
      expect(report.relayWarning).toBeNull();
      expect(report.timeframe).toBe("1w");
      expect(report.relayQueries).toBe(6);
      expect(JSON.stringify(report)).not.toContain(secret);
      const card = widget(report, "profile-card").card;
      expect(card).toMatchObject({
        name: "Ada Lovelace",
        about: "Public notes about relays.",
        picture: "https://images.example/a.png",
        banner: "https://images.example/b.png",
        nip05: "ada@exosquare.com",
        website: "https://example.com/ada",
        npub: operator.npub,
        following: 1,
        followers: 1,
        notes: 8,
        relays: 1,
        zaps: 0,
      });
      expect(card.joinedAt).toBe(clock - 5_000);
      expect(widget(report, "post-mix").mix).toEqual({ note: 5, reply: 1, quote: 1, repost: 1 });
      expect(widget(report, "queue-pulse")).toMatchObject({ drafts: 2, unsigned: 0, queued: 0, sent7d: 0 });
      expect(widget(report, "hour-heat").timezone).toBe("Asia/Hong_Kong");
      expect(widget(report, "hour-heat").preferred).toEqual([9, 18]);
      const notes = series(report, "notes");
      const stepped = notes.candles.find((candle) => candle.close === 5);
      expect(stepped).toMatchObject({ open: 0, high: 5, low: 0, close: 5 });
      expect(series(report, "engagement").candles.some((candle) => candle.open === 0 && candle.close === 1)).toBe(true);
      expect(series(report, "following").candles.at(-1)?.close).toBe(1);
      expect(research.listSnapshots("demo", "following", clock)).toEqual([{ value: 1, capturedAt: clock }]);
      const strip = widget(report, "performance-strip");
      expect(strip.top.map((note) => note.excerpt)).toEqual(["hot note"]);
      expect(strip.bottom.map((note) => note.excerpt)).toEqual(["Hidden"]);
      expect(strip.top[0]?.multiplier).toBeGreaterThan(0);
      expect(strip.bottom[0]?.multiplier).toBe(0);

      await publishMany(url, [
        operator.signFixture({
          kind: 3,
          created_at: unixSeconds(clock + 86_400),
          tags: [
            ["p", reactor.pubkey],
            ["p", follower.pubkey],
          ],
          content: "",
        }),
      ]);
      clock += 2 * 86_400;
      const later = (await (await api.get("/api/dashboard?profileId=demo&timeframe=1w")).json()) as DashboardReport;
      const following = series(later, "following");
      expect(following.candles.at(-1)?.close).toBe(2);
      expect(following.delta.absolute).toBe(1);
      expect(research.listSnapshots("demo", "following", clock)).toEqual([
        { value: 1, capturedAt: 1_700_000_000 },
        { value: 2, capturedAt: clock },
      ]);
      expect(later.widgets.filter((item) => item.kind === "metric-candles").map((item) => (item.kind === "metric-candles" ? item.metric : ""))).toEqual([
        "followers",
        "following",
        "notes",
        "replies",
        "engagement",
        "zaps",
      ]);
    } finally {
      close();
      await relay.stop();
    }
  }, 30_000);

  test("keeps the queue when the relays do not answer and does not invent followers", async () => {
    const port = await closedPort();
    const dir = mkdtempSync(join(tmpdir(), "dashboard-down-"));
    const operator = createMockSigner(mode);
    writeProfile(dir, operator, `ws://127.0.0.1:${port}`);
    const { app, close, research } = createApp({ dataDir: dir, now: () => unixSeconds(1_700_000_000) });
    try {
      const api = await authed(app);
      const saved = await api.post("/api/drafts", {
        profileId: "demo",
        draft: { type: "note", content: "Still here.", proposedFireAt: 1_700_003_600 },
      });
      expect(saved.status).toBe(200);
      const response = await api.get("/api/dashboard?profileId=demo");
      expect(response.status).toBe(200);
      const report = (await response.json()) as DashboardReport;
      expect(report.relayWarning).toBe("The relays did not answer.");
      expect(widget(report, "profile-card").card.followers).toBeNull();
      expect(widget(report, "profile-card").card.following).toBeNull();
      expect(widget(report, "queue-pulse").drafts).toBe(1);
      expect(series(report, "followers").candles).toEqual([]);
      expect(research.listSnapshots("demo", "following", 1_700_000_000)).toEqual([]);
    } finally {
      close();
    }
  });
});

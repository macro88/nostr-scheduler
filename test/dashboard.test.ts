import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { relayUrl, unixSeconds } from "../src/domain/brand.ts";
import { createApp } from "../src/http/app.ts";
import { createMockSigner } from "../src/mock-signer/index.ts";
import { windowOf } from "../src/research/candles.ts";
import type { DashboardReport, DashboardWidget } from "../src/research/dashboard.ts";
import { ResearchStore } from "../src/research/store.ts";
import { publishToRelay } from "../src/test-relay/client.ts";
import { LocalRelay } from "../src/test-relay/relay.ts";

const createdAt = 1_700_000_000;
const mode = { NOSTR_SCHEDULER_MODE: "test" };
const example = readFileSync(new URL("../examples/criteria/example-profile.md", import.meta.url), "utf8");
const secret = "nsec1notarealkeyxxxxxxxx";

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
    get: (path: string) => app.request(`http://127.0.0.1:4173${path}`, { headers: { host: headers.host, cookie } }),
    post: (path: string, payload: unknown) =>
      app.request(`http://127.0.0.1:4173${path}`, { method: "POST", headers, body: JSON.stringify(payload) }),
  };
}

function widget<K extends DashboardWidget["kind"]>(report: DashboardReport, kind: K): Extract<DashboardWidget, { kind: K }> {
  const found = report.widgets.find((item) => item.kind === kind);
  if (!found || found.kind !== kind) throw new Error(`missing ${kind} widget`);
  return found as Extract<DashboardWidget, { kind: K }>;
}

describe("GET /api/dashboard", () => {
  test("loads the operator profile, candles, and queue without creating work", async () => {
    const relay = new LocalRelay();
    const url = await relay.start();
    const dir = mkdtempSync(join(tmpdir(), "dashboard-api-"));
    const operator = createMockSigner(mode);
    const reactor = createMockSigner(mode);
    const followA = createMockSigner(mode);
    const followB = createMockSigner(mode);
    writeProfile(dir, operator, url);
    const now = unixSeconds(createdAt + 80);
    const window = windowOf("1w", now);
    const research = new ResearchStore(join(dir, "research.sqlite"));
    for (let step = 0; step < 7; step += 1) {
      research.insertMetricFixture({
        profileId: "demo",
        metricId: "following",
        value: 20 + step,
        capturedAt: window.startAt + step * window.bucketSeconds + 60,
      });
    }
    research.close();
    const at = (offset: number) => unixSeconds(createdAt + offset);
    const card = operator.signFixture({
      kind: 0,
      created_at: at(-20),
      tags: [],
      content: JSON.stringify({
        name: "macro88",
        about: "Life after the purple pill.",
        picture: "https://cdn.example/a.png",
        banner: "https://cdn.example/b.jpg",
        nip05: "macro88@exosquare.com",
        website: "https://github.com/macro88",
      }),
    });
    const contact = operator.signFixture({
      kind: 3,
      created_at: at(-15),
      tags: [
        ["p", followA.pubkey],
        ["p", followB.pubkey],
      ],
      content: "",
    });
    const notes = Array.from({ length: 5 }, (_, index) =>
      operator.signFixture({ kind: 1, created_at: at(index + 1), tags: [], content: `quiet ${index + 1}` }),
    );
    const hot = operator.signFixture({ kind: 1, created_at: at(10), tags: [], content: "hot note" });
    const reply = operator.signFixture({
      kind: 1,
      created_at: at(11),
      tags: [["e", hot.id, "", "reply"]],
      content: "a public reply",
    });
    const reaction = reactor.signFixture({ kind: 7, created_at: at(24), tags: [["e", hot.id]], content: "+" });
    const zap = reactor.signFixture({ kind: 9735, created_at: at(25), tags: [["e", hot.id]], content: "{}" });
    try {
      for (const event of [card, contact, ...notes, hot, reply, reaction, zap]) {
        const result = await publishToRelay(relayUrl(url), event);
        expect(result.accepted).toBe(true);
      }
      const { app, close } = createApp({ dataDir: dir, now: () => now });
      try {
        const api = await authed(app);
        expect((await api.get("/api/dashboard")).status).toBe(400);
        expect((await api.get("/api/dashboard?profileId=demo&timeframe=1y")).status).toBe(400);
        const drafted = await api.post("/api/drafts", {
          profileId: "demo",
          draft: { type: "note", content: "Saved draft", proposedFireAt: createdAt + 3_600 },
        });
        expect(drafted.status).toBe(200);
        const composed = await api.post("/api/compose", {
          profileId: "demo",
          draft: { type: "note", content: "Waiting to sign", proposedFireAt: createdAt + 7_200 },
        });
        expect(composed.status).toBe(200);
        const response = await api.get("/api/dashboard?profileId=demo&timeframe=1w");
        expect(response.status).toBe(200);
        const report = (await response.json()) as DashboardReport;
        expect(report.profileId).toBe("demo");
        expect(report.timeframe).toBe("1w");
        expect(report.relayQueries).toBeGreaterThan(0);
        const profile = widget(report, "profile-card").card;
        expect(profile).toMatchObject({
          name: "macro88",
          about: "Life after the purple pill.",
          picture: "https://cdn.example/a.png",
          banner: "https://cdn.example/b.jpg",
          nip05: "macro88@exosquare.com",
          website: "https://github.com/macro88",
          npub: operator.npub,
          following: 2,
          followers: null,
          notes: 6,
          replies: 1,
          zaps: 1,
        });
        expect(profile.joinedAt).toBe(at(-20));
        const following = report.series.find((item) => item.id === "following");
        const notesSeries = report.series.find((item) => item.id === "notes");
        const engagement = report.series.find((item) => item.id === "engagement");
        expect(following?.candles.length).toBe(7);
        expect(following?.candles[0]?.open).toBe(20);
        expect(following?.candles.at(-1)?.close).toBe(2);
        expect(notesSeries?.candles.length).toBe(7);
        expect(notesSeries?.candles.at(-1)?.close).toBe(6);
        expect(engagement?.candles.at(-1)?.close).toBe(3);
        expect(widget(report, "queue-pulse")).toMatchObject({ drafts: 1, unsigned: 1, queued: 0, sent7d: 0 });
        expect(widget(report, "hour-heat").hours).toHaveLength(24);
        const strip = widget(report, "performance-strip");
        expect(strip.top.some((row) => row.excerpt === "hot note")).toBe(true);
        expect(JSON.stringify(report)).not.toContain(secret);
        expect(report.widgets.some((item) => item.kind === "metric-candles")).toBe(true);
        const again = await api.get("/api/dashboard?profileId=demo&timeframe=1d");
        expect(again.status).toBe(200);
        const day = (await again.json()) as DashboardReport;
        expect(day.timeframe).toBe("1d");
        expect(day.series.find((item) => item.id === "notes")?.candles).toHaveLength(24);
        const items = (await (await api.get("/api/items?profileId=demo")).json()) as { status: string }[];
        expect(items.map((item) => item.status).sort()).toEqual(["approved", "draft"]);
      } finally {
        close();
      }
    } finally {
      await relay.stop();
    }
  }, 30_000);

  test("empty relays still return a read-only report", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dashboard-empty-"));
    const operator = createMockSigner(mode);
    writeProfile(dir, operator, "ws://127.0.0.1:9");
    writeFileSync(
      join(dir, "profiles.yaml"),
      [
        "profiles:",
        "  - id: demo",
        "    label: Demo",
        `    npub: ${operator.npub}`,
        `    pubkey: ${operator.pubkey}`,
        "    suggester_id: demo-suggester",
        "    signer:",
        "      kind: mock",
        "    relays: []",
        "    read_nip65: false",
        "",
      ].join("\n"),
    );
    const { app, close } = createApp({ dataDir: dir, now: () => unixSeconds(createdAt) });
    try {
      const api = await authed(app);
      const response = await api.get("/api/dashboard?profileId=demo");
      expect(response.status).toBe(200);
      const report = (await response.json()) as DashboardReport;
      expect(report.relayQueries).toBe(0);
      expect(widget(report, "profile-card").card.followers).toBeNull();
      expect(widget(report, "profile-card").card.following).toBeNull();
      expect(await (await api.get("/api/items?profileId=demo")).json()).toEqual([]);
    } finally {
      close();
    }
  });
});

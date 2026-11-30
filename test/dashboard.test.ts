import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { profileId, relayUrl, unixSeconds } from "../src/domain/brand.ts";
import { createApp } from "../src/http/app.ts";
import { ResearchStore } from "../src/research/store.ts";
import { createMockSigner } from "../src/mock-signer/index.ts";
import { publishToRelay } from "../src/test-relay/client.ts";
import { LocalRelay } from "../src/test-relay/relay.ts";

const mode = { NOSTR_SCHEDULER_MODE: "test" };
const createdAt = 1_700_000_000;

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "dashboard-api-"));
}

function writeProfile(dir: string, signer: ReturnType<typeof createMockSigner>, relay: string) {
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
      "",
    ].join("\n"),
  );
}

async function authed(app: ReturnType<typeof createApp>["app"]) {
  const opened = await app.request("http://127.0.0.1:4173/api/session", { headers: { host: "127.0.0.1:4173" } });
  const body = (await opened.json()) as { token: string };
  const cookie = opened.headers.get("set-cookie")?.split(";")[0] ?? "";
  return {
    get: (path: string) => app.request(`http://127.0.0.1:4173${path}`, { headers: { host: "127.0.0.1:4173", cookie } }),
  };
}

describe("GET /api/dashboard", () => {
  test("returns profile card widgets and metric series", async () => {
    const dir = tempDir();
    const relay = new LocalRelay();
    const url = await relay.start();
    const signer = createMockSigner(mode);
    writeProfile(dir, signer, url);
    const at = (offset: number) => unixSeconds(createdAt + offset);
    const kind0 = signer.signFixture({
      kind: 0,
      created_at: at(0),
      tags: [],
      content: JSON.stringify({
        name: "Operator",
        about: "Scheduling notes.",
        picture: "https://example.com/a.png",
        banner: "https://example.com/b.png",
        nip05: "operator@example.com",
      }),
    });
    const follow = signer.signFixture({
      kind: 3,
      created_at: at(1),
      tags: [
        ["p", "aa".repeat(32)],
        ["p", "bb".repeat(32)],
      ],
      content: "",
    });
    const note = signer.signFixture({ kind: 1, created_at: at(100), tags: [], content: "hello dashboard" });
    await publishToRelay(relayUrl(url), kind0);
    await publishToRelay(relayUrl(url), follow);
    await publishToRelay(relayUrl(url), note);

    const { app, close } = createApp({ dataDir: dir, now: () => at(200) });
    const api = await authed(app);
    const missing = await api.get("/api/dashboard");
    expect(missing.status).toBe(400);
    const response = await api.get("/api/dashboard?profileId=demo&timeframe=1w");
    expect(response.status).toBe(200);
    const report = (await response.json()) as {
      widgets: { kind: string; card?: { name: string | null; following: number | null } }[];
      series: { id: string; candles: unknown[] }[];
    };
    const card = report.widgets.find((widget) => widget.kind === "profile-card");
    expect(card?.card?.name).toBe("Operator");
    expect(card?.card?.following).toBe(2);
    expect(report.series.some((row) => row.id === "notes" && row.candles.length > 0)).toBe(true);
    close();
    await relay.stop();
  });

  test("rejects a missing profile id", async () => {
    const dir = tempDir();
    const signer = createMockSigner(mode);
    writeProfile(dir, signer, "ws://127.0.0.1:9");
    const store = new ResearchStore(join(dir, "research.sqlite"));
    store.seedMetricSnapshots([
      { profileId: profileId("demo"), metricId: "following", value: 4, capturedAt: unixSeconds(createdAt - 3_600) },
      { profileId: profileId("demo"), metricId: "following", value: 6, capturedAt: unixSeconds(createdAt - 1_800) },
    ]);
    store.close();
    const { app, close } = createApp({ dataDir: dir, now: () => unixSeconds(createdAt) });
    const api = await authed(app);
    const bad = await api.get("/api/dashboard?profileId=missing");
    expect(bad.status).toBeGreaterThanOrEqual(400);
    close();
  });
});
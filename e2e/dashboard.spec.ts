import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { goToSection } from "./nav.ts";
import { relayUrl, unixSeconds } from "../src/domain/brand.ts";
import { createMockSigner } from "../src/mock-signer/index.ts";
import { windowOf } from "../src/research/candles.ts";
import { ResearchStore } from "../src/research/store.ts";
import { publishToRelay } from "../src/test-relay/client.ts";
import { LocalRelay } from "../src/test-relay/relay.ts";

const mode = { NOSTR_SCHEDULER_MODE: "test" };

function startUi(dataDir: string): Promise<ChildProcess> {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const child = spawn(process.execPath, ["src/http/serve.ts"], {
    cwd: root,
    env: {
      ...process.env,
      NOSTR_SCHEDULER_MODE: "test",
      NOSTR_SCHEDULER_DATA: dataDir,
      PORT: "4177",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    output += chunk;
  });
  child.stderr?.on("data", (chunk: string) => {
    output += chunk;
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(output || "ui did not start")), 20_000);
    const ready = () => {
      if (!output.includes("ui http://127.0.0.1:4177")) return;
      clearTimeout(timer);
      resolve(child);
    };
    child.stdout?.on("data", ready);
    child.on("exit", () => {
      clearTimeout(timer);
      reject(new Error(output || "ui exited"));
    });
  });
}

test("shows a loaded profile card, timeframe candles, and operator widgets", async ({ page }) => {
  test.setTimeout(60_000);
  const relay = new LocalRelay();
  const url = await relay.start();
  const dir = mkdtempSync(join(tmpdir(), "dashboard-ui-"));
  const operator = createMockSigner(mode);
  const reactor = createMockSigner(mode);
  const followA = createMockSigner(mode);
  const followB = createMockSigner(mode);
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
      "    relays:",
      `      - ${url}`,
      "    read_nip65: false",
      "",
    ].join("\n"),
  );
  const now = Math.floor(Date.now() / 1000);
  const window = windowOf("1w", now);
  const research = new ResearchStore(join(dir, "research.sqlite"));
  for (let step = 0; step < 7; step += 1) {
    research.insertMetricFixture({
      profileId: "demo",
      metricId: "following",
      value: step < 4 ? 1 : 2,
      capturedAt: window.startAt + step * window.bucketSeconds + 120,
    });
  }
  research.close();
  const at = (offset: number) => unixSeconds(now - offset);
  const card = operator.signFixture({
    kind: 0,
    created_at: at(86_400 * 20),
    tags: [],
    content: JSON.stringify({
      name: "macro88",
      about: "Life after the purple pill.",
      nip05: "macro88@exosquare.com",
      website: "https://github.com/macro88",
    }),
  });
  const contact = operator.signFixture({
    kind: 3,
    created_at: at(86_400 * 10),
    tags: [
      ["p", followA.pubkey],
      ["p", followB.pubkey],
    ],
    content: "",
  });
  const notes = Array.from({ length: 5 }, (_, index) =>
    operator.signFixture({
      kind: 1,
      created_at: at(86_400 * (6 - index) - 3_600),
      tags: [],
      content: `quiet ${index + 1}`,
    }),
  );
  const hot = operator.signFixture({ kind: 1, created_at: at(3_600), tags: [], content: "hot note" });
  const events = [
    card,
    contact,
    ...notes,
    hot,
    reactor.signFixture({ kind: 7, created_at: at(1_800), tags: [["e", hot.id]], content: "+" }),
    reactor.signFixture({ kind: 9735, created_at: at(900), tags: [["e", hot.id]], content: "{}" }),
  ];
  for (const event of events) {
    const result = await publishToRelay(relayUrl(url), event);
    expect(result.accepted).toBe(true);
  }

  const child = await startUi(dir);
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") posts.push(request.url());
  });
  try {
    await page.goto("http://127.0.0.1:4177/");
    await expect(page.getByTestId("nav-dashboard")).toBeVisible();
    await goToSection(page, "dashboard");
    await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    await expect(page.getByTestId("dashboard-card")).toBeVisible();
    await expect(page.getByTestId("dashboard-name")).toHaveText("macro88");
    await expect(page.getByTestId("dashboard")).toContainText("macro88@exosquare.com");
    await expect(page.getByTestId("dashboard")).toContainText("Life after the purple pill.");
    await expect(page.getByTestId("dashboard-followers")).toHaveText("Followers unknown");
    await expect(page.getByTestId("timeframe")).toBeVisible();
    await expect(page.getByTestId("candle-chart")).toBeVisible();
    await expect(page.getByTestId("dashboard-ohlc")).toBeVisible();
    await page.getByTestId("timeframe-1d").click();
    await expect(page.getByTestId("timeframe-1d")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("candle-chart")).toBeVisible();
    await page.getByTestId("timeframe-1w").click();
    await expect(page.getByTestId("queue-pulse")).toBeVisible();
    await expect(page.getByTestId("performance-strip")).toBeVisible();
    await expect(page.getByTestId("hour-heat")).toBeVisible();
    await expect(page.getByTestId("dashboard").getByRole("button", { name: "Approve" })).toHaveCount(0);
    const results = await new AxeBuilder({ page }).analyze();
    const blocking = results.violations.filter((item) => item.impact === "serious" || item.impact === "critical");
    expect(blocking).toEqual([]);
    mkdirSync("/opt/cursor/artifacts", { recursive: true });
    await page.screenshot({ path: "/opt/cursor/artifacts/dashboard.png", fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: "/opt/cursor/artifacts/dashboard-narrow.png", fullPage: true });
    const items = await page.evaluate(async () => {
      const response = await fetch("/api/items?profileId=demo");
      return response.json();
    });
    expect(items).toEqual([]);
    expect(posts).toEqual([]);
  } finally {
    await relay.stop();
    if (child.exitCode === null) child.kill("SIGTERM");
  }
});

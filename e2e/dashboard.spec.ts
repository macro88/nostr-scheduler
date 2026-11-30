import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { goToSection } from "./nav.ts";
import { relayUrl, unixSeconds } from "../src/domain/brand.ts";
import { createMockSigner } from "../src/mock-signer/index.ts";
import { publishToRelay } from "../src/test-relay/client.ts";
import { LocalRelay } from "../src/test-relay/relay.ts";
import { ResearchStore } from "../src/research/store.ts";
import { profileId } from "../src/domain/brand.ts";

const mode = { NOSTR_SCHEDULER_MODE: "test" };
const createdAt = 1_700_000_000;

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

test("dashboard profile card, timeframe control, and candle series", async ({ page }) => {
  test.setTimeout(60_000);
  const relay = new LocalRelay();
  const url = await relay.start();
  const dir = mkdtempSync(join(tmpdir(), "dashboard-ui-"));
  const operator = createMockSigner(mode);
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
  const at = (offset: number) => unixSeconds(createdAt + offset);
  const kind0 = operator.signFixture({
    kind: 0,
    created_at: at(0),
    tags: [],
    content: JSON.stringify({ name: "Arena Operator", about: "Daily pulse.", picture: "https://example.com/p.png" }),
  });
  const note = operator.signFixture({ kind: 1, created_at: at(50), tags: [], content: "visible on dashboard" });
  await publishToRelay(relayUrl(url), kind0);
  await publishToRelay(relayUrl(url), note);
  const research = new ResearchStore(join(dir, "research.sqlite"));
  const now = at(200);
  for (let hour = 0; hour < 6; hour += 1) {
    research.seedMetricSnapshots([
      { profileId: profileId("demo"), metricId: "following", value: 10 + hour, capturedAt: unixSeconds(now - (6 - hour) * 3_600) },
    ]);
  }
  research.close();

  const ui = await startUi(dir);
  try {
    await page.goto("http://127.0.0.1:4177/");
    await goToSection(page, "dashboard");
    await expect(page.getByTestId("dashboard-profile-card")).toBeVisible();
    await expect(page.getByText("Arena Operator")).toBeVisible();
    await expect(page.getByTestId("dashboard-timeframe-1d")).toBeVisible();
    await page.getByTestId("dashboard-timeframe-1w").click();
    await expect(page.getByTestId("dashboard-candle-chart")).toBeVisible();
    await expect(page.getByTestId("dashboard-queue-pulse")).toBeVisible();
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations.filter((row) => row.impact === "critical")).toEqual([]);
  } finally {
    ui.kill("SIGTERM");
    await relay.stop();
  }
});
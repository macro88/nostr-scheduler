import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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

const mode = { NOSTR_SCHEDULER_MODE: "test" };
const bannerPng = readFileSync(fileURLToPath(new URL("./fixtures/dashboard-banner.png", import.meta.url)));
const avatarPng = readFileSync(fileURLToPath(new URL("./fixtures/dashboard-avatar.png", import.meta.url)));

function startUi(dataDir: string): Promise<ChildProcess> {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const child = spawn(process.execPath, ["src/http/serve.ts"], {
    cwd: root,
    env: {
      ...process.env,
      NOSTR_SCHEDULER_MODE: "test",
      NOSTR_SCHEDULER_DATA: dataDir,
      PORT: "4178",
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
      if (!output.includes("ui http://127.0.0.1:4178")) return;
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

test("shows the loaded profile, a timeframe, and the queue without signing", async ({ page }) => {
  test.setTimeout(60_000);
  const relay = new LocalRelay();
  const url = await relay.start();
  const dir = mkdtempSync(join(tmpdir(), "dashboard-ui-"));
  const operator = createMockSigner(mode);
  const reactor = createMockSigner(mode);
  const follower = createMockSigner(mode);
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
  const at = (offset: number) => unixSeconds(now + offset);
  const first = operator.signFixture({ kind: 1, created_at: at(-180), tags: [], content: "first public note" });
  const second = operator.signFixture({ kind: 1, created_at: at(-120), tags: [], content: "second public note" });
  const events = [
    operator.signFixture({
      kind: 0,
      created_at: at(-30),
      tags: [],
      content: JSON.stringify({
        display_name: "Ada Lovelace",
        about: "Life after the purple pill.",
        picture: "https://images.example/avatar.png",
        banner: "https://images.example/banner.png",
        nip05: "ada@exosquare.com",
        website: "https://example.com/ada",
      }),
    }),
    operator.signFixture({ kind: 3, created_at: at(-25), tags: [["p", reactor.pubkey]], content: "" }),
    follower.signFixture({ kind: 3, created_at: at(-24), tags: [["p", operator.pubkey]], content: "" }),
    first,
    second,
    reactor.signFixture({ kind: 7, created_at: at(-60), tags: [["e", second.id]], content: "+" }),
  ];
  for (const event of events) {
    const result = await publishToRelay(relayUrl(url), event);
    expect(result.accepted).toBe(true);
  }

  const child = await startUi(dir);
  await page.route("https://images.example/**", (route) => {
    const image = route.request().url().includes("avatar") ? avatarPng : bannerPng;
    return route.fulfill({ status: 200, contentType: "image/png", body: image });
  });
  try {
    await page.goto("http://127.0.0.1:4178/");
    await goToSection(page, "dashboard");
    await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    await expect(page.getByTestId("nav-dashboard")).toHaveAttribute("aria-current", "page");
    const primary = await page.locator(".nav-primary button").evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-testid")),
    );
    expect(primary).toEqual(["nav-compose", "nav-board", "nav-calendar", "nav-sign"]);
    await page.evaluate(async () => {
      const opened = await fetch("/api/session");
      const body = (await opened.json()) as { token: string };
      const saved = await fetch("/api/drafts", {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": body.token },
        body: JSON.stringify({
          profileId: "demo",
          draft: { type: "note", content: "Local draft for the queue.", proposedFireAt: Math.floor(Date.now() / 1000) + 3600 },
        }),
      });
      if (!saved.ok) throw new Error(await saved.text());
    });
    await page.reload();
    const posts: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST") posts.push(request.url());
    });
    await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    await expect(page.getByTestId("dashboard-name")).toHaveText("Ada Lovelace");
    await expect(page.getByTestId("dashboard-nip05")).toHaveText("ada@exosquare.com");
    await expect(page.getByTestId("dashboard-about")).toHaveText("Life after the purple pill.");
    await expect(page.getByTestId("dashboard-cadence")).toHaveText("2 posts span 1 min. That is too short for a weekly rate.");
    await expect(page.getByTestId("dashboard-website")).toHaveAttribute("href", "https://example.com/ada");
    await expect(page.getByTestId("dashboard-banner").locator("img")).toHaveAttribute("src", "https://images.example/banner.png");
    await expect(page.getByTestId("dashboard-following")).toContainText("1");
    await expect(page.getByTestId("dashboard-followers")).toContainText("1");
    await expect(page.getByTestId("dashboard-stat-notes")).toContainText("2");
    await expect(page.getByTestId("timeframe-1w")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("dashboard-notes-close")).toHaveText("2");
    await expect(page.getByTestId("dashboard-engagement-close")).toHaveText("1");
    await expect(page.getByTestId("dashboard-metric-notes")).toContainText("Up 2 from zero");
    await expect(page.getByTestId("dashboard-drafts")).toContainText("1");
    await expect(page.getByTestId("dashboard-heat")).toBeVisible();
    await expect(page.getByTestId("dashboard").getByRole("button", { name: "Approve" })).toHaveCount(0);
    await page.getByTestId("timeframe-1d").click();
    await expect(page.getByTestId("timeframe-1d")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("dashboard-notes-close")).toHaveText("2");
    await page.getByTestId("dashboard-drafts").click();
    await expect(page.getByRole("heading", { name: "Write a note" })).toBeVisible();
    await goToSection(page, "dashboard");
    expect(posts).toEqual([]);
    const results = await new AxeBuilder({ page }).analyze();
    const blocking = results.violations.filter((item) => item.impact === "serious" || item.impact === "critical");
    expect(blocking).toEqual([]);
    mkdirSync("/opt/cursor/artifacts", { recursive: true });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.screenshot({ path: "/opt/cursor/artifacts/dashboard-desktop.png", fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: "/opt/cursor/artifacts/dashboard-mobile.png", fullPage: true });
  } finally {
    await relay.stop();
    if (child.exitCode === null) child.kill("SIGTERM");
  }
});

import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { goToSection } from "./nav.ts";
import { createMockSigner } from "../src/mock-signer/index.ts";
import { LocalRelay } from "../src/test-relay/relay.ts";

const mode = { NOSTR_SCHEDULER_MODE: "test" };
const root = fileURLToPath(new URL("..", import.meta.url));

function startUi(dataDir: string): Promise<ChildProcess> {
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

function reportStatus(dataDir: string, args: Record<string, unknown>): Promise<unknown> {
  const child = spawn(process.execPath, ["src/cli/main.ts", "mcp", "--data", dataDir], {
    cwd: root,
    env: { ...process.env, ...mode },
    stdio: ["pipe", "pipe", "inherit"],
  });
  return new Promise((resolve, reject) => {
    createInterface({ input: child.stdout }).once("line", (line) => {
      child.stdin.end();
      const message = JSON.parse(line) as { result?: unknown; error?: { message: string } };
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "report_status", arguments: args } })}\n`);
  });
}

test("shows one card per role and a real report updates the scout card live", async ({ page }) => {
  test.setTimeout(60_000);
  const relay = new LocalRelay();
  const url = await relay.start();
  const dir = mkdtempSync(join(tmpdir(), "team-ui-"));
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

  const child = await startUi(dir);
  try {
    await page.goto("http://127.0.0.1:4177/");
    await goToSection(page, "team");
    await expect(page.getByRole("heading", { name: "Team", level: 1 })).toBeVisible();
    for (const role of ["director", "scout", "writer", "editor"]) {
      await expect(page.getByTestId(`team-card-${role}`)).toContainText("Not started");
    }
    await page.evaluate(() => Object.assign(window, { teamPageMarker: true }));
    await reportStatus(dir, {
      profileId: "demo",
      suggesterId: "demo-suggester",
      role: "scout",
      state: "working",
      line: "scanning two authors",
    });
    const scout = page.getByTestId("team-card-scout");
    await expect(scout).toContainText("Working");
    await expect(scout).toContainText("scanning two authors");
    await expect(scout).not.toContainText("Not started");
    expect(await page.evaluate(() => "teamPageMarker" in window)).toBe(true);
    await expect(page.getByTestId("team-card-writer")).toContainText("Not started");
    await expect(page.getByTestId("team").getByRole("button", { name: /approve|sign|publish/i })).toHaveCount(0);
    const results = await new AxeBuilder({ page }).analyze();
    const blocking = results.violations.filter((item) => item.impact === "serious" || item.impact === "critical");
    expect(blocking).toEqual([]);
    await page.keyboard.press("1");
    await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
    await page.keyboard.press("9");
    await expect(page.getByRole("heading", { name: "Performance" })).toBeVisible();
  } finally {
    await relay.stop();
    if (child.exitCode === null) child.kill("SIGTERM");
  }
});

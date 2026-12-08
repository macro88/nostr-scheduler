import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { goToSection } from "./nav.ts";
import { createMockSigner } from "../src/mock-signer/index.ts";
import { LocalRelay } from "../src/test-relay/relay.ts";

const mode = { NOSTR_SCHEDULER_MODE: "test" };
const headings = {
  inbox: "Inbox",
  compose: "Write a note",
  board: "Board",
  sign: "Sign",
} as const;

function startUi(dataDir: string): Promise<ChildProcess> {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const child = spawn(process.execPath, ["src/http/serve.ts"], {
    cwd: root,
    env: {
      ...process.env,
      NOSTR_SCHEDULER_MODE: "test",
      NOSTR_SCHEDULER_DATA: dataDir,
      PORT: "4179",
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
      if (!output.includes("ui http://127.0.0.1:4179")) return;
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

test("main nav closes the manage profile editor", async ({ page }) => {
  test.setTimeout(60_000);
  const relay = new LocalRelay();
  const url = await relay.start();
  const dir = mkdtempSync(join(tmpdir(), "profile-editor-nav-"));
  const signer = createMockSigner(mode);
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
      `      - ${url}`,
      "    read_nip65: false",
      "",
    ].join("\n"),
  );
  const child = await startUi(dir);
  try {
    await page.goto("http://127.0.0.1:4179/");
    await expect(page.getByTestId("profile")).toBeVisible();
    for (const name of Object.keys(headings) as (keyof typeof headings)[]) {
      await page.getByTestId("profile").click();
      await page.getByTestId("manage-profiles").click();
      await expect(page.getByTestId("profile-settings")).toBeVisible();
      await goToSection(page, name);
      await expect(page.getByTestId("profile-settings")).toHaveCount(0);
      await expect(page.getByRole("heading", { name: headings[name], exact: true })).toBeVisible();
    }
  } finally {
    child.kill();
    await relay.stop();
  }
});

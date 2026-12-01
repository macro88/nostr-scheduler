import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { goToSection } from "./nav.ts";
import { suggestionId, unixSeconds } from "../src/domain/brand.ts";
import { noteUnsigned } from "../src/domain/event.ts";
import { createMockSigner } from "../src/mock-signer/index.ts";
import { LocalRelay } from "../src/test-relay/relay.ts";
import { pasteWarning } from "../src/domain/private-key.ts";
import { WorkStore } from "../src/work/store.ts";

const dataDir = "e2e/run";
const example = readFileSync(new URL("../examples/criteria/example-profile.md", import.meta.url), "utf8");

function durations(value: string): number[] {
  return value.split(",").map((part) => {
    const text = part.trim();
    if (text.endsWith("ms")) return Number.parseFloat(text) / 1000;
    return Number.parseFloat(text);
  });
}

async function colorTokens(page: Page) {
  return page.evaluate(() => {
    const probe = document.createElement("span");
    document.body.append(probe);
    const colorOf = (name: string) => {
      probe.style.color = `var(${name})`;
      return getComputedStyle(probe).color;
    };
    const paint = { danger: colorOf("--color-danger-fg"), focus: colorOf("--color-focus") };
    probe.remove();
    return paint;
  });
}

async function fieldPaint(locator: ReturnType<Page["locator"]>) {
  return locator.evaluate((node) => {
    const style = getComputedStyle(node);
    const probe = document.createElement("span");
    document.body.append(probe);
    const colorOf = (name: string) => {
      probe.style.color = `var(${name})`;
      return getComputedStyle(probe).color;
    };
    const paint = {
      borderColor: style.borderTopColor,
      borderWidth: style.borderTopWidth,
      outlineColor: style.outlineColor,
      outlineWidth: style.outlineWidth,
      outlineStyle: style.outlineStyle,
      transition: style.transitionDuration,
      danger: colorOf("--color-danger-fg"),
      focus: colorOf("--color-focus"),
    };
    probe.remove();
    return paint;
  });
}

async function shotField(page: Page, locator: ReturnType<Page["locator"]>, name: string) {
  const dir = process.env.SCREENSHOT_DIR?.trim();
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const box = await locator.boundingBox();
  if (!box) return;
  const pad = 12;
  await page.screenshot({
    path: `${dir}/${name}.png`,
    animations: "disabled",
    clip: {
      x: Math.max(0, box.x - pad),
      y: Math.max(0, box.y - pad),
      width: box.width + pad * 2,
      height: box.height + pad * 2,
    },
  });
}

async function setScheme(page: Page, scheme: "light" | "dark") {
  await page.evaluate((value) => {
    const root = document.documentElement;
    root.style.setProperty("--motion-duration-fast", "0ms");
    root.style.setProperty("--motion-duration-base", "0ms");
    root.dataset.theme = "nostr";
    root.dataset.scheme = value;
  }, scheme);
  await page.evaluate(() => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)));
  }));
  await expect.poll(() => page.locator("html").getAttribute("data-scheme")).toBe(scheme);
}

function profileFile(signer: { npub: string; pubkey: string }, relay: string) {
  mkdirSync(`${dataDir}/criteria`, { recursive: true });
  writeFileSync(`${dataDir}/criteria/demo.md`, example.replace("profile_id: example", "profile_id: demo"));
  writeFileSync(
    `${dataDir}/profiles.yaml`,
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

async function post(page: Page, path: string, payload: unknown) {
  return page.evaluate(
    async ({ path, payload }) => {
      const session = (await fetch("/api/session").then((response) => response.json())) as { token: string };
      const response = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": session.token },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new Error(await response.text());
      return response.json();
    },
    { path, payload },
  );
}

async function clear(page: Page) {
  const existing = (await page.evaluate(async () => {
    const response = await fetch("/api/items?profileId=demo");
    return response.json();
  })) as { id: string; status: string }[];
  for (const item of existing) {
    if (item.status === "suggestion") await post(page, `/api/items/${item.id}/reject`, { reason: "clear" });
    if (["approved", "signed", "queued", "failed"].includes(item.status)) {
      await post(page, `/api/items/${item.id}/discard`, { reason: "clear" });
    }
  }
}

test("keyboard approve, reject with undo, and schedule", async ({ page }) => {
  const relay = new LocalRelay();
  const url = await relay.start();
  const signer = createMockSigner({ NOSTR_SCHEDULER_MODE: "test" });
  profileFile(signer, url);
  await page.exposeFunction("__nostrSign", (event: Parameters<typeof signer.signEvent>[0]) => signer.signEvent(event));
  await page.goto("/");
  await clear(page);
  const fireAt = Math.floor(Date.now() / 1000) + 3600;
  await post(page, "/api/suggestions", {
    profileId: "demo",
    rationale: "keys",
    draft: { type: "note", content: "Keyboard note", proposedFireAt: fireAt },
  });
  await page.reload();
  await goToSection(page, "inbox");
  await page.getByTestId("suggestion").focus();
  await page.keyboard.press("a");
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Approved" })).toBeVisible();

  await post(page, "/api/suggestions", {
    profileId: "demo",
    rationale: "undo",
    draft: { type: "note", content: "Undo note", proposedFireAt: fireAt },
  });
  await page.reload();
  await goToSection(page, "inbox");
  await page.getByTestId("suggestion").focus();
  await page.keyboard.press("r");
  await page.getByTestId("reject-reason").fill("not now");
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Suggestion rejected" })).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("suggestion").filter({ hasText: "Undo note" })).toBeVisible();

  await page.getByTestId("nav-compose").click();
  await page.getByTestId("note-text").fill("Scheduled from the keyboard");
  await page.keyboard.press("Control+Enter");
  await expect(page.getByTestId("note-text")).toBeFocused();
  await expect(page.getByTestId("note-text")).toHaveValue("");
  await relay.stop();
});

test("empty, loading, and error states", async ({ page }) => {
  const relay = new LocalRelay();
  const url = await relay.start();
  profileFile(createMockSigner({ NOSTR_SCHEDULER_MODE: "test" }), url);
  let itemsMode: "empty" | "slow" | "error" = "empty";
  await page.route("**/api/research**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  await page.route("**/api/items**", async (route) => {
    const mode = itemsMode;
    if (mode === "slow") await new Promise((resolve) => setTimeout(resolve, 700));
    if (mode === "error") {
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "database exploded" }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
  });
  await page.route("**/api/log", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  await page.goto("/");
  await goToSection(page, "inbox");
  await expect(page.getByTestId("empty")).toContainText("Nothing is waiting.");
  await goToSection(page, "calendar");
  await expect(page.getByTestId("empty")).toContainText("No notes in the queue.");
  await goToSection(page, "log");
  await expect(page.getByTestId("empty")).toContainText("Nothing has been sent yet.");
  await page.getByTestId("nav-sign").click();
  await expect(page.getByTestId("empty")).toContainText("Nothing is waiting to be signed.");

  itemsMode = "slow";
  await page.reload();
  await goToSection(page, "inbox");
  await expect(page.getByTestId("skeleton")).toBeVisible();
  await expect(page.getByText("Nothing is waiting.")).toHaveCount(0);
  await expect(page.getByTestId("empty")).toContainText("Nothing is waiting.");

  itemsMode = "error";
  await page.reload();
  await goToSection(page, "inbox");
  await expect(page.getByTestId("inline-error").locator("p").first()).toContainText("Try again");
  await expect(page.getByTestId("inline-error").locator("p").first()).not.toContainText("exploded");
  await relay.stop();
});

test("single-key shortcuts turn off and stay out of text fields", async ({ page }) => {
  const relay = new LocalRelay();
  const url = await relay.start();
  const signer = createMockSigner({ NOSTR_SCHEDULER_MODE: "test" });
  profileFile(signer, url);
  await page.goto("/");
  await clear(page);
  const fireAt = Math.floor(Date.now() / 1000) + 3600;
  await post(page, "/api/suggestions", {
    profileId: "demo",
    rationale: "keys",
    draft: { type: "note", content: "Shortcut note", proposedFireAt: fireAt },
  });
  await page.reload();
  await page.getByTestId("profile").click();
  await page.keyboard.press("2");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Dashboard");
  await page.getByTestId("shortcuts").uncheck();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("profile")).toBeFocused();
  await goToSection(page, "inbox");
  await page.getByTestId("suggestion").focus();
  await page.keyboard.press("a");
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  await expect(page.getByTestId("suggestion").filter({ hasText: "Shortcut note" })).toBeVisible();
  await page.reload();
  await page.getByTestId("profile").click();
  await expect(page.getByTestId("shortcuts")).not.toBeChecked();
  await page.getByTestId("shortcuts").check();
  await page.keyboard.press("Escape");
  await goToSection(page, "inbox");
  await page.getByTestId("suggestion").focus();
  await page.keyboard.press("a");
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Approved" })).toBeVisible();
  await relay.stop();
});

test("discarding a queued item asks first and escape returns to discard", async ({ page }) => {
  const relay = new LocalRelay();
  const url = await relay.start();
  const signer = createMockSigner({ NOSTR_SCHEDULER_MODE: "test" });
  profileFile(signer, url);
  await page.exposeFunction("__nostrSign", (event: Parameters<typeof signer.signEvent>[0]) => signer.signEvent(event));
  await page.addInitScript(() => {
    const target = window as Window & {
      nostr?: { signEvent: (event: unknown) => Promise<unknown> };
      __nostrSign?: (event: unknown) => Promise<unknown>;
    };
    target.nostr = {
      signEvent: (event) => {
        if (!target.__nostrSign) throw new Error("missing signer");
        return target.__nostrSign(event);
      },
    };
  });
  await page.goto("/");
  await clear(page);
  const fire = new Date();
  if (fire.getHours() >= 18) {
    fire.setDate(fire.getDate() + 1);
    fire.setHours(12, 15, 0, 0);
  } else {
    fire.setHours(Math.max(fire.getHours() + 1, 9), 15, 0, 0);
  }
  const rollsForward = fire.getDate() !== new Date().getDate();
  const fireAt = Math.floor(fire.getTime() / 1000);
  await post(page, "/api/compose", {
    profileId: "demo",
    draft: { type: "note", content: "Queued for discard", proposedFireAt: fireAt },
  });
  await page.getByTestId("nav-sign").click();
  await page.getByTestId("sign-browser").click();
  await expect(page.getByTestId("sign-status")).toContainText("Queued");
  await goToSection(page, "calendar");
  await page.getByTestId("view-day").click();
  if (rollsForward) await page.getByRole("button", { name: "Next" }).click();
  const noteAlign = await page.locator(".slot-item p").first().evaluate((node) => getComputedStyle(node).textAlign);
  expect(["start", "left"]).toContain(noteAlign);
  await page.getByTestId("calendar-item").filter({ hasText: "Queued for discard" }).click();
  await expect(page.getByTestId("frozen-note")).toHaveCount(0);
  await page.getByTestId("discard").click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Keep" })).toBeFocused();
  const shotDir = process.env.SCREENSHOT_DIR?.trim();
  if (shotDir) {
    mkdirSync(shotDir, { recursive: true });
    for (const theme of ["light", "dark"] as const) {
      await setScheme(page, theme);
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await expect(dialog).toBeVisible();
        await page.screenshot({ path: `${shotDir}/discard-sheet-${theme}-${width}.png`, animations: "disabled" });
      }
    }
    await page.setViewportSize({ width: 1280, height: 720 });
    await setScheme(page, "light");
  }
  const sheetPaint = await dialog.evaluate((node) => {
    return [...node.querySelectorAll("button")].map((button) => {
      const style = getComputedStyle(button);
      const background = style.backgroundColor;
      const border = Number.parseFloat(style.borderTopWidth);
      const filled = background !== "rgba(0, 0, 0, 0)" && background !== "transparent";
      return { name: button.textContent ?? "", filled, border };
    });
  });
  expect(sheetPaint.length).toBeGreaterThan(0);
  for (const button of sheetPaint) expect(button.filled || button.border >= 1, button.name).toBe(true);
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Discard" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("calendar-detail")).toBeVisible();
  await expect(page.getByTestId("discard")).toBeFocused();
  await relay.stop();
});

test("a signed item explains that the time is frozen", async ({ page }) => {
  const relay = new LocalRelay();
  const url = await relay.start();
  const signer = createMockSigner({ NOSTR_SCHEDULER_MODE: "test" });
  profileFile(signer, url);
  await page.goto("/");
  await clear(page);
  const fire = new Date();
  fire.setSeconds(0, 0);
  if (fire.getHours() >= 16) {
    fire.setDate(fire.getDate() + 1);
    fire.setHours(10, 15, 0, 0);
  } else {
    fire.setHours(Math.min(Math.max(fire.getHours() + 1, 10), 16), 15, 0, 0);
  }
  const fireAt = Math.floor(fire.getTime() / 1000);
  const created = (await post(page, "/api/compose", {
    profileId: "demo",
    draft: { type: "note", content: "Signed and still frozen", proposedFireAt: fireAt },
  })) as { id: string };
  const store = new WorkStore(`${dataDir}/app.sqlite`);
  const item = store.get(suggestionId(created.id));
  if (item.status !== "approved" || item.draft.type !== "note") throw new Error("expected an approved note");
  const signed = await signer.signEvent(noteUnsigned({ pubkey: signer.pubkey, content: item.draft.content, createdAt: item.draft.proposedFireAt }));
  store.transition(item.id, { type: "sign", events: [signed] }, unixSeconds(Math.floor(Date.now() / 1000)));
  store.close();
  await page.reload();
  await goToSection(page, "calendar");
  const frozen = page.getByTestId("calendar-item").filter({ hasText: "Signed and still frozen" });
  if (!(await frozen.isVisible())) await page.getByRole("button", { name: "Next" }).click();
  await frozen.scrollIntoViewIfNeeded();
  await frozen.click();
  await expect(page.getByTestId("frozen-note")).toHaveText("This event is signed, so the time is frozen. Discard it and sign again to choose a new time.");
  await relay.stop();
});

test("the time picker traps focus and returns it on escape", async ({ page }) => {
  const relay = new LocalRelay();
  const url = await relay.start();
  profileFile(createMockSigner({ NOSTR_SCHEDULER_MODE: "test" }), url);
  await page.goto("/");
  await page.getByTestId("nav-compose").click();
  await page.getByTestId("schedule").click();
  await expect(page.getByTestId("time-day")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByTestId("time-apply")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("time-picker")).toHaveCount(0);
  await expect(page.getByTestId("schedule")).toBeFocused();
  await relay.stop();
});

test("the composer shows one live preview and keeps the shortcut off the page", async ({ page }) => {
  const relay = new LocalRelay();
  const url = await relay.start();
  profileFile(createMockSigner({ NOSTR_SCHEDULER_MODE: "test" }), url);
  await page.goto("/");
  await clear(page);
  await page.getByTestId("nav-compose").click();
  await expect(page.getByText("Control or Command and Enter schedules.")).toHaveCount(0);
  await expect(page.getByText("Control or Command and Enter signs and schedules.")).toHaveCount(0);
  await page.getByTestId("note-text").fill("draft line for the queue");
  await expect(page.getByTestId("compose-preview")).toContainText("draft line for the queue");
  await expect(page.getByTestId("composer-draft")).toHaveCount(0);
  await page.getByTestId("note-text").press("Control+Enter");
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Scheduled" })).toBeVisible();
  await expect(page.getByTestId("preview-line")).toHaveCount(0);
  await relay.stop();
});

async function expectInView(page: Page, testId: string) {
  const item = page.getByTestId(testId);
  await item.scrollIntoViewIfNeeded();
  const box = await item.boundingBox();
  const viewport = page.viewportSize();
  expect(box, testId).toBeTruthy();
  expect(viewport, "viewport").toBeTruthy();
  if (!box || !viewport) return;
  expect(box.x, testId).toBeGreaterThanOrEqual(-1);
  expect(box.y, testId).toBeGreaterThanOrEqual(-1);
  expect(box.x + box.width, testId).toBeLessThanOrEqual(viewport.width + 1);
  expect(box.y + box.height, testId).toBeLessThanOrEqual(viewport.height + 1);
  const clipped = await item.evaluate((element) => element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1);
  expect(clipped, testId).toBe(false);
}

test("a phone week card shows an excerpt only when it is at least 44px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const relay = new LocalRelay();
  const url = await relay.start();
  profileFile(createMockSigner({ NOSTR_SCHEDULER_MODE: "test" }), url);
  await page.goto("/");
  await clear(page);
  const fireAt = Math.floor(Date.now() / 1000) + 3600;
  await post(page, "/api/compose", {
    profileId: "demo",
    draft: { type: "note", content: "ship the relay table before the call", proposedFireAt: fireAt },
  });
  await page.reload();
  await goToSection(page, "calendar");
  await page.getByTestId("view-week").click();
  const card = page.getByTestId("calendar-item").filter({ hasText: "ship the relay table" });
  await expect(card).toBeVisible();
  await card.evaluate((node) => {
    node.style.height = "60px";
    node.style.maxHeight = "60px";
  });
  const excerpt = card.locator(".wevt-excerpt");
  await expect(excerpt).toBeVisible();
  const fits = await card.evaluate((node) => {
    const line = node.querySelector(".wevt-excerpt")?.getBoundingClientRect();
    const status = node.querySelector(".status, .status-flag")?.getBoundingClientRect();
    if (!line || !status) return false;
    const style = getComputedStyle(node);
    const contentRight = node.getBoundingClientRect().right - Number.parseFloat(style.paddingRight) - Number.parseFloat(style.borderRightWidth);
    const overlaps = line.left < status.right - 1 && line.right > status.left + 1 && line.top < status.bottom - 1 && line.bottom > status.top + 1;
    return Math.abs(line.right - contentRight) <= 1 && !overlaps;
  });
  expect(fits).toBe(true);
  await card.evaluate((node) => {
    node.style.height = "32px";
    node.style.maxHeight = "32px";
    node.style.minHeight = "0px";
  });
  await expect(excerpt).toHaveCount(0);
  await relay.stop();
});

test("narrow screens keep navigation and queue controls reachable", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const relay = new LocalRelay();
  const url = await relay.start();
  profileFile(createMockSigner({ NOSTR_SCHEDULER_MODE: "test" }), url);
  await page.goto("/");
  for (const name of ["dashboard", "inbox", "compose", "board", "calendar", "log", "sign", "outliers", "research", "performance"]) await expectInView(page, `nav-${name}`);
  await goToSection(page, "calendar");
  for (const name of ["prev", "view-week", "view-day", "next", "publish-due"]) await expectInView(page, name);
  await relay.stop();
});

test("a toast does not cover schedule", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const relay = new LocalRelay();
  const url = await relay.start();
  profileFile(createMockSigner({ NOSTR_SCHEDULER_MODE: "test" }), url);
  await page.goto("/");
  await page.getByTestId("nav-compose").click();
  await page.getByTestId("note-text").fill("Short note");
  await page.getByTestId("save-draft").click();
  await expect(page.locator("[data-sonner-toast]")).toBeVisible();
  await page.getByTestId("save-draft").scrollIntoViewIfNeeded();
  const covered = await page.evaluate(() => {
    const toast = document.querySelector("[data-sonner-toast]")?.getBoundingClientRect();
    const button = document.querySelector("[data-testid=save-draft]")?.getBoundingClientRect();
    if (!toast || !button) return true;
    return button.top < toast.bottom && button.bottom > toast.top && button.left < toast.right && button.right > toast.left;
  });
  expect(covered).toBe(false);
  await relay.stop();
});

test("the time control uses a 24-hour British date and refuses the past", async ({ page }) => {
  const relay = new LocalRelay();
  const url = await relay.start();
  profileFile(createMockSigner({ NOSTR_SCHEDULER_MODE: "test" }), url);
  await page.goto("/");
  await page.getByTestId("nav-compose").click();
  await expect(page.getByTestId("schedule")).toHaveText(/\w{3} \d{1,2} \w{3}, \d{2}:\d{2}/);
  await page.getByTestId("schedule").click();
  await page.getByTestId("time-hour").press("ArrowUp");
  await page.getByTestId("time-minute").fill("15");
  await page.getByTestId("time-apply").click();
  await expect(page.getByTestId("schedule")).toHaveText(/\w{3} \d{1,2} \w{3}, \d{2}:15/);
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
  await page.getByTestId("schedule").click();
  await page.getByTestId("time-year").fill(String(yesterday.getFullYear()));
  await page.getByTestId("time-month").fill(String(yesterday.getMonth() + 1));
  await page.getByTestId("time-day").fill(String(yesterday.getDate()));
  await page.getByTestId("time-apply").click();
  await page.getByTestId("note-text").fill("too late");
  await page.getByTestId("save-draft").click();
  await expect(page.getByTestId("inline-error")).toContainText("Choose a future date and time.");
  await expect(page.getByTestId("inline-error")).not.toContainText("Technical detail");
  await expect(page.getByTestId("save-draft")).toBeEnabled();
  const ahead = new Date(Date.now() + 8 * 24 * 60 * 60 * 1000);
  await page.getByTestId("schedule").click();
  await page.getByTestId("time-year").fill(String(ahead.getFullYear()));
  await page.getByTestId("time-month").fill(String(ahead.getMonth() + 1));
  await page.getByTestId("time-day").fill(String(ahead.getDate()));
  await page.getByTestId("time-apply").click();
  await page.getByTestId("save-draft").click();
  await expect(page.getByTestId("inline-error")).toContainText("further ahead than you can sign");
  await expect(page.getByTestId("inline-error")).not.toContainText("Technical detail");
  await relay.stop();
});

test("the time picker stays inside the viewport", async ({ page }) => {
  const relay = new LocalRelay();
  const url = await relay.start();
  profileFile(createMockSigner({ NOSTR_SCHEDULER_MODE: "test" }), url);
  await page.goto("/");
  await page.getByTestId("nav-compose").click();
  for (const size of [
    { width: 1280, height: 800 },
    { width: 390, height: 800 },
  ]) {
    await page.setViewportSize(size);
    await page.getByTestId("schedule").click();
    const picker = page.getByTestId("time-picker");
    await expect(picker).toBeVisible();
    for (const name of ["time-day", "time-month", "time-year", "time-hour", "time-minute"]) {
      await expect(page.getByTestId(name)).not.toHaveValue("");
    }
    const fitted = await picker.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const inside = box.top >= 0 && box.left >= 0 && box.right <= window.innerWidth + 1 && box.bottom <= window.innerHeight + 1;
      const labels = [...node.querySelectorAll("label")].map((label) => label.getBoundingClientRect());
      let overlap = false;
      for (let i = 0; i < labels.length; i += 1) {
        for (let j = i + 1; j < labels.length; j += 1) {
          const a = labels[i];
          const b = labels[j];
          if (!a || !b) continue;
          if (a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1) overlap = true;
        }
      }
      const narrow = [...node.querySelectorAll("input")].some((input) => input.getBoundingClientRect().width < 64);
      return inside && !overlap && !narrow;
    });
    expect(fitted, `${size.width}`).toBe(true);
    await page.getByTestId("time-apply").click();
  }
  await relay.stop();
});

test("the page does not load a forbidden typeface", async ({ page }) => {
  const relay = new LocalRelay();
  const url = await relay.start();
  profileFile(createMockSigner({ NOSTR_SCHEDULER_MODE: "test" }), url);
  await page.goto("/");
  const families = await page.evaluate(async () => {
    await document.fonts.ready;
    const nodes = [document.body, document.querySelector("h1"), document.querySelector(".wordmark"), document.querySelector(".editor")].filter(Boolean);
    return nodes.map((node) => getComputedStyle(node as Element).fontFamily).join(" | ");
  });
  expect(families).toContain("Atkinson Hyperlegible");
  expect(families).not.toMatch(/Literata|Be Vietnam Pro/);
  expect(families).not.toMatch(/Inter|Geist|Instrument|Fraunces|Space Grotesk|Public Sans|Source Serif|Roboto/i);
  await page.evaluate(() => localStorage.setItem("nostr-scheduler-theme", "light"));
  await page.reload();
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.scheme)).toBe("light");
  const light = await page.evaluate(async () => {
    await document.fonts.ready;
    const root = getComputedStyle(document.documentElement);
    const sample = document.querySelector(".wordmark") ?? document.body;
    return {
      bg: root.getPropertyValue("--color-bg").trim().toLowerCase(),
      body: root.getPropertyValue("--font-body"),
      variation: getComputedStyle(sample).fontVariationSettings,
      loaded: document.fonts.check("16px \"Atkinson Hyperlegible\""),
    };
  });
  expect(light.bg).toBe("#f5f2f7");
  expect(light.body).toContain("Atkinson Hyperlegible");
  expect(light.variation).toBe("normal");
  expect(light.loaded).toBe(true);
  await page.evaluate(() => localStorage.setItem("nostr-scheduler-theme", "dark"));
  await page.reload();
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.scheme)).toBe("dark");
  const dark = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    return {
      bg: root.getPropertyValue("--color-bg").trim().toLowerCase(),
      surface: root.getPropertyValue("--color-surface").trim().toLowerCase(),
      accentOn: root.getPropertyValue("--color-accent-on").trim().toLowerCase(),
    };
  });
  expect(dark.bg).toBe("#161018");
  expect(dark.surface).toBe("#2c2236");
  expect(dark.accentOn).toBe("#160e1a");
  await relay.stop();
});

test("a pasted private key blocks the composer until it is removed", async ({ page }) => {
  const relay = new LocalRelay();
  const url = await relay.start();
  profileFile(createMockSigner({ NOSTR_SCHEDULER_MODE: "test" }), url);
  await page.goto("/");
  await clear(page);
  await page.getByTestId("nav-compose").click();
  const pasted = "nsec1notarealkeyxxxxxxxx";
  await page.getByTestId("note-text").fill(`see ${pasted} in the note`);
  const alert = page.getByTestId("private-key-alert");
  await expect(alert).toHaveText(pasteWarning);
  await expect(page.getByTestId("note-text")).toHaveAttribute("aria-describedby", "private-key-alert");
  await expect(page.getByTestId("save-draft")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save without scheduling" })).toBeDisabled();
  const note = page.getByTestId("note-text");
  await expect(note).toBeFocused();
  const tokens = await colorTokens(page);
  const danger = await fieldPaint(note);
  expect(durations(danger.transition).every((value) => Math.abs(value - 0.12) < 0.01)).toBe(true);
  await expect.poll(async () => (await fieldPaint(note)).borderColor).toBe(tokens.danger);
  await expect.poll(async () => (await fieldPaint(note)).borderWidth).toBe("1px");
  await expect.poll(async () => (await fieldPaint(note)).outlineColor).toBe(tokens.danger);
  await expect.poll(async () => (await fieldPaint(note)).outlineWidth).toBe("2px");
  await note.blur();
  const resting = await fieldPaint(note);
  expect(resting.borderColor).toBe(resting.danger);
  expect(resting.outlineStyle).toBe("none");
  await shotField(page, note, "secret-composer-unfocused");
  await note.focus();
  await shotField(page, note, "secret-composer-focused");
  for (const theme of ["light", "dark"] as const) {
    await setScheme(page, theme);
    const paint = await page.getByTestId("save-draft").evaluate((node) => {
      const probe = document.createElement("span");
      document.body.append(probe);
      const read = (name: string) => {
        probe.style.color = `var(${name})`;
        return getComputedStyle(probe).color;
      };
      const style = getComputedStyle(node);
      const fill = read("--color-disabled-bg");
      const ink = read("--color-disabled-fg");
      probe.remove();
      return { background: style.backgroundColor, color: style.color, fill, ink };
    });
    expect(paint.background, theme).toBe(paint.fill);
    expect(paint.color, theme).toBe(paint.ink);
    const results = await new AxeBuilder({ page }).analyze();
    const blocking = results.violations.filter((item) => item.impact === "serious" || item.impact === "critical");
    expect(blocking, `${theme}\n${JSON.stringify(blocking, null, 2)}`).toEqual([]);
  }
  await page.getByTestId("note-text").fill("a clean note");
  await expect(alert).toHaveCount(0);
  await page.evaluate(() => {
    document.documentElement.style.removeProperty("--motion-duration-fast");
  });
  const noteField = page.getByTestId("note-text");
  await expect.poll(async () => {
    const paint = await fieldPaint(noteField);
    return paint.outlineColor === paint.focus && paint.borderColor !== paint.danger && paint.outlineWidth === "2px";
  }).toBe(true);
  await expect(page.getByTestId("save-draft")).toBeEnabled();
  await expect(page.getByRole("button", { name: "Save without scheduling" })).toBeEnabled();
  await relay.stop();
});

test("axe finds no serious or critical issues", async ({ page }) => {
  const relay = new LocalRelay();
  const url = await relay.start();
  profileFile(createMockSigner({ NOSTR_SCHEDULER_MODE: "test" }), url);
  await page.goto("/");
  for (const name of ["dashboard", "inbox", "compose", "board", "calendar", "log", "sign", "outliers", "research", "performance"]) {
    await goToSection(page, name);
    for (const theme of ["light", "dark"] as const) {
      await setScheme(page, theme);
      const results = await new AxeBuilder({ page }).analyze();
      const blocking = results.violations.filter((item) => item.impact === "serious" || item.impact === "critical");
      expect(blocking, `${name} ${theme}\n${JSON.stringify(blocking, null, 2)}`).toEqual([]);
    }
  }
  await relay.stop();
});

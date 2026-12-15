import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { expect, test, type Page } from "@playwright/test";
import { goToSection } from "./nav.ts";
import { createMockSigner } from "../src/mock-signer/index.ts";
import { startOfWeek } from "../web/src/format.ts";

const dataDir = "e2e/run";

function openData(signer: { npub: string; pubkey: string }) {
  mkdirSync(dataDir, { recursive: true });
  const sqlite = `${dataDir}/app.sqlite`;
  if (existsSync(sqlite)) {
    const db = new DatabaseSync(sqlite);
    db.exec("DELETE FROM work_items");
    db.close();
  }
  writeFileSync(
    `${dataDir}/profiles.yaml`,
    ["profiles:", "  - id: desk", "    label: Desk", `    npub: ${signer.npub}`, `    pubkey: ${signer.pubkey}`, "    suggester_id: desk-suggester", "    signer:", "      kind: nip07", "    relays: []", "    read_nip65: false", "    allow_public_relays: false", ""].join("\n"),
  );
}

async function compose(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await page.goto("/");
  await page.getByTestId("nav-compose").click();
  await page.getByTestId("note-text").fill("Zoom check");
  await expect(page.getByTestId("keep-note")).toBeVisible();
}

async function previewBox(page: Page) {
  return page.evaluate(() => {
    const nodes = [...document.querySelectorAll("[data-testid='preview-line'], .q-preview, .rail-excerpt")];
    const node = nodes.find((item) => item.getBoundingClientRect().width > 0) ?? nodes[0];
    if (!node) return { text: "", width: 0, right: 0, bottom: 0, statusLeft: 0, statusTop: 0 };
    const box = node.getBoundingClientRect();
    const status = node.parentElement?.querySelector(".status-slot, .note-preview-actions")?.getBoundingClientRect();
    return {
      text: (node.textContent ?? "").trim(),
      width: box.width,
      right: box.right,
      bottom: box.bottom,
      statusLeft: status?.left ?? box.left,
      statusTop: status?.top ?? box.bottom,
    };
  });
}

test("zoom and reflow keep the schedule actions and the queue preview readable", async ({ page }) => {
  openData(createMockSigner({ NOSTR_SCHEDULER_MODE: "test" }));
  await page.addInitScript(() => localStorage.setItem("nostr-scheduler-theme", "light"));
  await compose(page, 1440, 900);
  await expect(page.getByTestId("save-draft")).toHaveText("Sign & schedule");
  await page.getByTestId("schedule").click();
  await expect(page.getByTestId("time-apply")).toHaveText("Use this time");
  await page.keyboard.press("Escape");
  const wide = await previewBox(page);
  if (wide.width > 0) {
    expect(wide.text).toBe("Zoom check");
    expect(wide.width).toBeGreaterThan(160);
    expect(wide.statusTop).toBeGreaterThanOrEqual(wide.bottom - 1);
  } else {
    await expect(page.getByTestId("note-text")).toHaveValue("Zoom check");
  }

  await page.setViewportSize({ width: 390, height: 844 });
  const narrow = await previewBox(page);
  if (narrow.width > 0) {
    expect(narrow.text).toBe("Zoom check");
    expect(narrow.width).toBeGreaterThan(120);
  } else {
    await expect(page.getByTestId("note-text")).toHaveValue("Zoom check");
  }
  const gap = await page.evaluate(() => {
    const actions = document.querySelector(".composer-actions")?.getBoundingClientRect();
    const queue = (document.querySelector(".queue-pane h2") ?? document.querySelector(".queue-pane"))?.getBoundingClientRect();
    const when = document.querySelector(".when-field")?.getBoundingClientRect();
    const count = document.querySelector(".char-count")?.getBoundingClientRect();
    return {
      queueGap: actions && queue ? queue.top - actions.bottom : 0,
      counterBelow: Boolean(when && count && count.top >= when.bottom - 1),
      overlap: Boolean(when && count && count.left < when.right && count.top < when.bottom && when.top < count.bottom),
    };
  });
  expect(gap.queueGap).toBeGreaterThan(16);
  expect(gap.counterBelow || !gap.overlap).toBe(true);

  await page.setViewportSize({ width: 320, height: 900 });
  await page.getByTestId("note-text").fill("A seventy six character note for the narrow count so the counter has two numbers.");
  const units = await page.evaluate(() => {
    const oneLine = (selector: string) => {
      const node = document.querySelector(selector);
      if (!(node instanceof HTMLElement)) return null;
      const box = node.getBoundingClientRect();
      return { text: node.textContent ?? "", height: box.height, rects: node.getClientRects().length, nowrap: getComputedStyle(node).whiteSpace };
    };
    return {
      count: oneLine(".char-count"),
      zone: oneLine("[data-testid='schedule-zone']"),
      date: oneLine("[data-testid='schedule']"),
    };
  });
  expect(units.count?.text).toMatch(/^\d+ \/ 280$/);
  expect(units.count?.nowrap).toBe("nowrap");
  expect(units.count?.rects).toBe(1);
  expect(units.zone?.nowrap).toBe("nowrap");
  expect(units.zone?.rects).toBe(1);
  expect(units.zone?.text).not.toMatch(/UTC UTC/);
  expect(units.date?.nowrap).toBe("nowrap");
  expect(units.date?.rects).toBe(1);
  await page.getByTestId("note-text").fill("Zoom check");

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => {
    document.documentElement.style.zoom = "200%";
  });
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.fit)).toBe("stack");
  await page.getByTestId("save-draft").scrollIntoViewIfNeeded();
  await page.getByTestId("save-draft").focus();
  await expect(page.getByTestId("save-draft")).toBeFocused();
  const zoomed = await page.evaluate(() => {
    const button = document.querySelector("[data-testid='save-draft']");
    const note = document.querySelector("[data-testid='save-note']");
    const date = document.querySelector("[data-testid='schedule']");
    const preview =
      [...document.querySelectorAll("[data-testid='preview-line'], .q-preview, .rail-excerpt")].find((node) => node.getBoundingClientRect().width > 0) ?? null;
    const box = (node: Element | null) => node?.getBoundingClientRect();
    const buttonBox = box(button);
    const noteBox = box(note);
    const dateBox = box(date);
    const previewBox = box(preview);
    return {
      height: window.innerHeight,
      buttonBottom: buttonBox ? buttonBox.bottom : 0,
      noteBottom: noteBox ? noteBox.bottom : 0,
      dateBottom: dateBox ? dateBox.bottom : 0,
      buttonWidth: buttonBox?.width ?? 0,
      previewWidth: previewBox?.width ?? 0,
      previewText: preview?.textContent ?? "",
      fit: document.documentElement.dataset.fit ?? "",
    };
  });
  expect(zoomed.fit).toBe("stack");
  if (zoomed.previewWidth > 0) {
    expect(zoomed.previewText).toBe("Zoom check");
    expect(zoomed.previewWidth).toBeGreaterThan(80);
  } else {
    await expect(page.getByTestId("note-text")).toHaveValue("Zoom check");
  }
  expect(zoomed.buttonBottom).toBeLessThanOrEqual(zoomed.height + 1);
  expect(zoomed.noteBottom).toBeLessThanOrEqual(zoomed.height + 1);
  expect(zoomed.dateBottom).toBeLessThanOrEqual(zoomed.height + 1);
  expect(zoomed.buttonWidth).toBeGreaterThan(40);

  await page.evaluate(() => {
    document.documentElement.style.zoom = "";
    document.documentElement.style.fontSize = "32px";
  });
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.fit)).toBe("wide");
  const textResize = await previewBox(page);
  expect(textResize.text).toBe("Zoom check");
  expect(textResize.width).toBeGreaterThan(100);
  expect(textResize.statusTop).toBeGreaterThanOrEqual(textResize.bottom - 1);

  await page.evaluate(() => {
    document.documentElement.style.fontSize = "";
  });
  await page.keyboard.down("Control");
  await page.keyboard.press("Equal");
  await page.keyboard.up("Control");
  const chrome = await page.evaluate(() => ({
    scale: window.visualViewport?.scale ?? 1,
    dpr: window.devicePixelRatio,
    innerWidth: window.innerWidth,
    zoom: getComputedStyle(document.documentElement).zoom,
  }));
  expect(chrome.zoom).toBe("1");

  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.fit)).toBe("stack");
  const pinch = await previewBox(page);
  expect(pinch.text).toBe("Zoom check");
  expect(pinch.width).toBeGreaterThan(80);
});

test("a three-line note fits in the focused 320 editor", async ({ page }) => {
  openData(createMockSigner({ NOSTR_SCHEDULER_MODE: "test" }));
  await page.addInitScript(() => localStorage.setItem("nostr-scheduler-theme", "light"));
  await compose(page, 320, 900);
  const sentence = "A longer note for the narrow page so the date and the actions stay together.";
  await page.getByTestId("note-text").fill(sentence);
  await page.getByTestId("note-text").focus();
  await expect(page.getByTestId("note-text")).toBeFocused();
  const fit = await page.getByTestId("note-text").evaluate((node) => {
    const field = node as HTMLTextAreaElement;
    const style = getComputedStyle(node);
    const mirror = document.createElement("div");
    mirror.style.position = "absolute";
    mirror.style.left = "0";
    mirror.style.top = "0";
    mirror.style.visibility = "hidden";
    mirror.style.whiteSpace = "pre-wrap";
    mirror.style.overflowWrap = "break-word";
    mirror.style.width = `${node.clientWidth}px`;
    mirror.style.font = style.font;
    mirror.style.lineHeight = style.lineHeight;
    mirror.style.letterSpacing = style.letterSpacing;
    mirror.textContent = field.value;
    document.body.append(mirror);
    const needed = mirror.getBoundingClientRect().height;
    mirror.remove();
    return { clientHeight: field.clientHeight, needed, fontSize: style.fontSize, lineHeight: style.lineHeight };
  });
  expect(Number.parseFloat(fit.lineHeight) / Number.parseFloat(fit.fontSize)).toBeGreaterThan(1.5);
  expect(Number.parseFloat(fit.fontSize)).toBeGreaterThanOrEqual(18);
  expect(fit.needed).toBeGreaterThan(18 * 2);
  expect(fit.clientHeight).toBeGreaterThanOrEqual(fit.needed - 1);
});

test("the persistence hint hides while an outcome is showing", async ({ page }) => {
  openData(createMockSigner({ NOSTR_SCHEDULER_MODE: "test" }));
  await page.goto("/");
  await page.getByTestId("nav-compose").click();
  await expect(page.getByTestId("keep-note")).toHaveText("Unsaved text is lost on reload. Save it to keep it in Queue.");
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
  await page.getByTestId("note-text").fill("Keep the draft");
  await page.getByTestId("schedule").click();
  await page.getByTestId("time-year").fill(String(yesterday.getFullYear()));
  await page.getByTestId("time-month").fill(String(yesterday.getMonth() + 1));
  await page.getByTestId("time-day").fill(String(yesterday.getDate()));
  await page.getByTestId("time-apply").click();
  await page.getByTestId("save-draft").click();
  await expect(page.getByText("Choose a future date and time.")).toBeVisible();
  await expect(page.getByTestId("keep-note")).toHaveCount(0);
  await page.reload();
  await page.getByTestId("nav-compose").click();
  await expect(page.getByTestId("note-text")).toHaveValue("");
  await expect(page.getByTestId("keep-note")).toBeVisible();
  await page.getByTestId("note-text").fill("Keep the draft");
  await page.getByTestId("save-note").click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await page.reload();
  await page.getByTestId("nav-compose").click();
  await expect(page.getByTestId("note-text")).toHaveValue("");
  await expect(page.locator("[data-testid='status-draft']:visible")).toHaveText("Saved");
  await expect(page.locator(".q-preview", { hasText: "Keep the draft" })).toBeVisible();
});

test("theme choices fit a 320 menu and the week grid scrolls", async ({ page }) => {
  openData(createMockSigner({ NOSTR_SCHEDULER_MODE: "test" }));
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/");
  await page.getByTestId("nav-compose").click();
  await page.getByTestId("profile").click();
  const choices = page.locator(".profile-menu button, .profile-menu input");
  const choiceCount = await choices.count();
  expect(choiceCount).toBeGreaterThanOrEqual(5);
  for (let index = 0; index < choiceCount; index += 1) {
    const box = await choices.nth(index).boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(320);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(700);
  }
  for (let step = 0; step < choiceCount; step += 1) {
    if (await page.getByTestId("theme-system").evaluate((node) => node === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(page.getByTestId("theme-system")).toBeFocused();
  await page.getByTestId("theme-system").click();
  await expect(page.getByTestId("theme-system")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await goToSection(page, "calendar");
  await expect(page.getByTestId("prev")).toBeVisible();
  await page.getByTestId("next").focus();
  await expect(page.getByTestId("next")).toBeFocused();
  const grid = page.getByTestId("week-grid");
  await grid.focus();
  await expect(grid).toBeFocused();
  const read = () =>
    grid.evaluate((node) => {
      const host = node.getBoundingClientRect();
      const days = [...node.querySelectorAll(".day-head")]
        .filter((day) => {
          const box = day.getBoundingClientRect();
          return box.right > host.left + 48 && box.left < host.right - 8;
        })
        .map((day) => (day.textContent ?? "").replace(/\s+/g, " ").trim());
      return { left: node.scrollLeft, wider: node.scrollWidth > node.clientWidth + 1, days };
    });
  const start = await read();
  expect(start.wider).toBe(true);
  expect(start.days.length).toBeGreaterThan(0);
  // Monday can leave today at scrollLeft 0. Move right first so ArrowLeft has room.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  const before = await read();
  expect(before.left).toBeGreaterThan(start.left + 40);
  await page.keyboard.press("ArrowLeft");
  const afterKey = await read();
  expect(afterKey.left).toBeLessThan(before.left - 40);
  expect(afterKey.days.join("|")).not.toBe(before.days.join("|"));
  const host = await grid.boundingBox();
  expect(host).not.toBeNull();
  await page.mouse.move(host!.x + host!.width / 2, host!.y + 80);
  await page.mouse.wheel(400, 0);
  await page.waitForTimeout(100);
  const afterWheel = await read();
  expect(afterWheel.left).toBeGreaterThan(afterKey.left + 40);
});

test("a long note scrolls inside the 320 editor", async ({ page }) => {
  openData(createMockSigner({ NOSTR_SCHEDULER_MODE: "test" }));
  const lines = Array.from({ length: 10 }, (_, index) => `${String(index + 1).padStart(2, "0")} local note line here`);
  const sentence = lines.join("\n");
  expect(sentence.length).toBeLessThanOrEqual(280);
  expect(sentence.length).toBeGreaterThan(200);
  for (const theme of ["light", "dark"] as const) {
    await page.addInitScript((value) => localStorage.setItem("nostr-scheduler-theme", value), theme);
    await page.setViewportSize({ width: 320, height: 900 });
    await page.goto("/");
    await page.getByTestId("nav-compose").click();
    const field = page.getByTestId("note-text");
    await field.fill(sentence);
    await field.focus();
    const start = await field.evaluate((node) => {
      const area = node as HTMLTextAreaElement;
      area.setSelectionRange(0, 0);
      area.scrollTop = 0;
      return { scrollTop: area.scrollTop, scrollHeight: area.scrollHeight, clientHeight: area.clientHeight, length: area.value.length };
    });
    expect(start.scrollHeight).toBeGreaterThan(start.clientHeight + 8);
    expect(start.scrollTop).toBe(0);
    await page.keyboard.press("Control+End");
    const end = await field.evaluate((node) => {
      const area = node as HTMLTextAreaElement;
      return { scrollTop: area.scrollTop, caret: area.selectionStart, length: area.value.length, value: area.value };
    });
    expect(end.caret).toBe(sentence.length);
    expect(end.scrollTop).toBeGreaterThan(0);
    expect(end.value).toBe(sentence);
    for (let step = 0; step < 8; step += 1) await page.keyboard.press("ArrowUp");
    const moved = await field.evaluate((node) => {
      const area = node as HTMLTextAreaElement;
      return { scrollTop: area.scrollTop, caret: area.selectionStart, value: area.value };
    });
    expect(moved.caret).toBeLessThan(sentence.length);
    expect(moved.scrollTop).toBeLessThan(end.scrollTop);
    expect(moved.value).toBe(sentence);
    await page.keyboard.press("Control+Home");
    const home = await field.evaluate((node) => {
      const area = node as HTMLTextAreaElement;
      return { scrollTop: area.scrollTop, caret: area.selectionStart, value: area.value };
    });
    expect(home.caret).toBe(0);
    expect(home.scrollTop).toBeLessThan(36);
    expect(home.value).toBe(sentence);
  }
});

test("a later note is not described as an empty queue", async ({ page }) => {
  const signer = createMockSigner({ NOSTR_SCHEDULER_MODE: "test" });
  openData(signer);
  await page.goto("/");
  await page.getByTestId("nav-compose").click();
  await expect(page.getByText("No notes in the queue.")).toBeVisible();
  await expect(page.getByText("No notes scheduled this week.")).toHaveCount(0);

  const thisWeek = Math.floor(Date.now() / 1000) + 2 * 60 * 60;
  await page.evaluate(async (fireAt) => {
    const session = await fetch("/api/session");
    const token = ((await session.json()) as { token: string }).token;
    const response = await fetch("/api/compose", {
      method: "POST",
      headers: { "content-type": "application/json", "x-csrf-token": token },
      body: JSON.stringify({ profileId: "desk", draft: { type: "note", content: "This week note", proposedFireAt: fireAt } }),
    });
    if (!response.ok) throw new Error(await response.text());
  }, thisWeek);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await page.getByTestId("nav-compose").click();
  await expect(page.locator(".q-preview").filter({ hasText: "This week note" })).toBeVisible();
  await expect(page.locator(".rail-excerpt")).toBeHidden();
  await expect(page.getByText("No notes in the queue.")).toHaveCount(0);
  await expect(page.getByText("No notes scheduled this week.")).toHaveCount(0);

  openData(signer);
  const now = Math.floor(Date.now() / 1000);
  const weekEnd = Math.floor(startOfWeek(new Date()).getTime() / 1000) + 7 * 24 * 60 * 60;
  const horizon = now + 7 * 24 * 60 * 60 - 120;
  const later = Math.min(weekEnd + 60, horizon);
  expect(later).toBeGreaterThanOrEqual(weekEnd);
  expect(later).toBeLessThan(now + 7 * 24 * 60 * 60);
  await page.evaluate(async (fireAt) => {
    const session = await fetch("/api/session");
    const token = ((await session.json()) as { token: string }).token;
    const response = await fetch("/api/compose", {
      method: "POST",
      headers: { "content-type": "application/json", "x-csrf-token": token },
      body: JSON.stringify({ profileId: "desk", draft: { type: "note", content: "Next week note", proposedFireAt: fireAt } }),
    });
    if (!response.ok) throw new Error(await response.text());
  }, later);
  await page.reload();
  await page.getByTestId("nav-compose").click();
  await expect(page.getByText("No notes scheduled this week.")).toBeVisible();
  await expect(page.getByText("No notes in the queue.")).toHaveCount(0);
  await expect(page.getByText("Next week note")).toHaveCount(0);
  const rows = await page.evaluate(async () => {
    const response = await fetch("/api/items?profileId=desk");
    return response.json() as Promise<{ preview: string; status: string }[]>;
  });
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ preview: "Next week note", status: "approved" });
});

async function storeNotes(page: Page, notes: { content: string; fireAt: number }[]) {
  await page.evaluate(async (items) => {
    const session = await fetch("/api/session");
    const token = ((await session.json()) as { token: string }).token;
    for (const item of items) {
      const response = await fetch("/api/compose", {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": token },
        body: JSON.stringify({ profileId: "desk", draft: { type: "note", content: item.content, proposedFireAt: item.fireAt } }),
      });
      if (!response.ok) throw new Error(await response.text());
    }
  }, notes);
}

test("a narrow overflow record keeps ordinary words whole", async ({ page }) => {
  openData(createMockSigner({ NOSTR_SCHEDULER_MODE: "test" }));
  const start = Math.floor(Date.now() / 1000) + 2 * 60 * 60;
  const notes = [
    "Friday cluster stays at its recorded minute.",
    "Relay list empty. This note stays on the machine until a signer is used.",
    "ok",
    "https://example.invalid/path/with/a/very/long/segment/that/should/wrap/inside/the/record",
  ].map((content, index) => ({ content, fireAt: start + index * 10 * 60 }));
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto("/");
  await storeNotes(page, notes);
  await goToSection(page, "calendar");
  await page.getByTestId("view-week").click();
  await expect(page.locator(".week-overflow h2")).toContainText(/\d+ notes, .+\d/);
  const record = page.locator(".overflow-row", { hasText: "recorded minute" });
  await record.scrollIntoViewIfNeeded();
  const measure = await page.evaluate(() => {
    const words = ["cluster", "machine", "recorded", "minute"];
    return [...document.querySelectorAll(".overflow-row")].map((row) => {
      const excerpt = row.querySelector("p");
      const status = row.querySelector(".status-slot");
      const time = row.querySelector("time");
      const excerptBox = excerpt?.getBoundingClientRect();
      const statusBox = status?.getBoundingClientRect();
      const rowBox = row.getBoundingClientRect();
      const textNode = excerpt?.firstChild;
      const wordBoxes = words.flatMap((word) => {
        const text = textNode?.textContent ?? "";
        const index = text.indexOf(word);
        if (!(textNode instanceof Text) || index < 0) return [];
        const range = document.createRange();
        range.setStart(textNode, index);
        range.setEnd(textNode, index + word.length);
        const rects = [...range.getClientRects()];
        return [{ word, lines: rects.length, width: rects[0]?.width ?? 0 }];
      });
      return {
        excerptWidth: excerptBox?.width ?? 0,
        rowWidth: rowBox?.width ?? 0,
        statusTop: statusBox?.top ?? 0,
        excerptBottom: excerptBox?.bottom ?? 0,
        timeText: time?.textContent ?? "",
        statusText: status?.textContent ?? "",
        words: wordBoxes,
      };
    });
  });
  expect(measure.length).toBeGreaterThanOrEqual(4);
  const seen = new Set(measure.flatMap((row) => row.words.map((word) => word.word)));
  expect([...seen].sort()).toEqual(["cluster", "machine", "minute", "recorded"]);
  for (const row of measure) {
    expect(row.excerptWidth).toBeGreaterThan(row.rowWidth * 0.75);
    expect(row.statusTop).toBeGreaterThanOrEqual(row.excerptBottom - 1);
    expect(row.timeText).toMatch(/^\d{2}:\d{2}$/);
    expect(row.statusText).toBe("Awaiting signature");
    for (const word of row.words) {
      expect(word.lines).toBe(1);
      expect(word.width).toBeGreaterThanOrEqual(48);
    }
  }
  const last = page.locator(".overflow-row").last();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeVisible();
  await expect(page.locator(".week-overflow h2")).toBeVisible();
});

test("a tall upcoming list leaves the schedule footer on the desktop", async ({ page }) => {
  openData(createMockSigner({ NOSTR_SCHEDULER_MODE: "test" }));
  const start = Math.floor(Date.now() / 1000) + 2 * 60 * 60;
  const notes = [
    "ok",
    "https://example.invalid/path/with/a/very/long/segment/that/should/wrap/inside/the/record",
    "Six words about a local queue item.",
    "Relay list empty. This note stays on the machine until a signer is used.",
    "xyzzy",
    "Friday cluster stays at its recorded minute.",
  ].map((content, index) => ({ content, fireAt: start + index * 8 * 60 }));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await storeNotes(page, notes);
  await page.getByTestId("nav-compose").click();
  const typed = "A local note, six words, and https://example.invalid/queue/item.";
  await page.getByTestId("note-text").fill(typed);
  const geometry = await page.evaluate(() => {
    const editor = document.querySelector("textarea.editor");
    const foot = document.querySelector(".composer-foot");
    const rail = document.querySelector(".queue-pane");
    if (!(editor instanceof HTMLElement) || !foot || !rail) return null;
    const editorBox = editor.getBoundingClientRect();
    const footBox = foot.getBoundingClientRect();
    const railBox = rail.getBoundingClientRect();
    return {
      editorClientWidth: editor.clientWidth,
      editorOffsetWidth: editor.offsetWidth,
      editorHeight: editorBox.height,
      footTop: footBox.top,
      footBottom: footBox.bottom,
      railHeight: railBox.height,
      innerHeight: window.innerHeight,
    };
  });
  expect(geometry).not.toBeNull();
  expect(geometry?.editorOffsetWidth).toBeGreaterThanOrEqual(640);
  expect(geometry?.editorOffsetWidth).toBeLessThanOrEqual(720);
  expect(geometry?.editorClientWidth).toBeGreaterThanOrEqual(640);
  expect(geometry?.editorHeight).toBeGreaterThanOrEqual(320);
  expect(geometry?.editorHeight).toBeLessThan(geometry?.innerHeight ?? 0);
  expect(geometry?.railHeight ?? 0).toBeGreaterThan((geometry?.editorHeight ?? 0) + 80);
  expect(geometry?.footTop ?? 0).toBeGreaterThan(0);
  expect(geometry?.footTop ?? 0).toBeLessThan(geometry?.innerHeight ?? 0);
  await expect(page.getByTestId("save-draft")).toBeVisible();
  await expect(page.getByTestId("note-text")).toHaveValue(typed);
});

for (const zone of ["UTC", "Asia/Hong_Kong"] as const) {
  test.describe(`upcoming summary in ${zone}`, () => {
    test.use({ timezoneId: zone });

    test("keeps a visible gap between the clock and the zone", async ({ page }) => {
      openData(createMockSigner({ NOSTR_SCHEDULER_MODE: "test" }));
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/");
      const fireAt = await page.evaluate(() => {
        const now = Math.floor(Date.now() / 1000);
        const week = new Date();
        week.setDate(week.getDate() - ((week.getDay() + 6) % 7));
        week.setHours(0, 0, 0, 0);
        const weekEnd = Math.floor(week.getTime() / 1000) + 7 * 24 * 60 * 60;
        const at = Math.min(now + 2 * 60 * 60, weekEnd - 120);
        if (at <= now) throw new Error("no remaining slot this week");
        return at;
      });
      await storeNotes(page, [{ content: "Zone check note", fireAt }]);
      const typed = "A local note for the narrow summary.";
      for (const width of [320, 390]) {
        for (const theme of ["light", "dark"]) {
          await page.setViewportSize({ width, height: 844 });
          await page.evaluate((value) => localStorage.setItem("nostr-scheduler-theme", value), theme);
          await page.reload();
          await page.getByTestId("nav-compose").click();
          await page.getByTestId("note-text").fill(typed);
          await page.locator(".rail-next").scrollIntoViewIfNeeded();
          const geometry = await page.evaluate(() => {
            const units = [...document.querySelectorAll(".rail-next .when-unit")].map((node) => {
              const box = node.getBoundingClientRect();
              return { text: node.textContent ?? "", left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
            });
            const summary = document.querySelector(".rail-summary");
            const list = document.querySelector(".rail-list");
            const editor = document.querySelector("textarea.editor");
            return {
              units,
              zoneName: Intl.DateTimeFormat().resolvedOptions().timeZone,
              editorLength: editor instanceof HTMLTextAreaElement ? editor.value.length : 0,
              summaryDisplay: summary ? getComputedStyle(summary).display : "",
              listDisplay: list ? getComputedStyle(list).display : "",
              horizontal: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              innerWidth: window.innerWidth,
            };
          });
          expect(geometry.zoneName).toBe(zone);
          expect(geometry.innerWidth).toBe(width);
          expect(geometry.editorLength).toBe(typed.length);
          expect(geometry.summaryDisplay).toBe("block");
          expect(geometry.listDisplay).toBe("none");
          expect(geometry.horizontal).toBe(0);
          expect(geometry.units).toHaveLength(2);
          const clock = geometry.units[0];
          const label = geometry.units[1];
          if (!clock || !label) throw new Error("the summary did not render a clock and a zone");
          expect(clock.text).toMatch(/^(Today|Tomorrow), \d{2}:\d{2}$/);
          expect(label.text).toBe(zone === "UTC" ? "UTC" : "Hong Kong UTC+08:00");
          expect(clock.width).toBeGreaterThan(0);
          expect(label.width).toBeGreaterThan(0);
          const beside = label.left >= clock.right + 4 && label.top < clock.bottom && clock.top < label.bottom;
          const below = label.top >= clock.bottom - 1;
          const overlaps = clock.left < label.right && label.left < clock.right && clock.top < label.bottom && label.top < clock.bottom;
          expect(overlaps).toBe(false);
          expect(beside || below).toBe(true);
        }
      }
    });
  });
}

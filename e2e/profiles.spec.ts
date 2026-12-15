import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import QRCode from "qrcode";
import { createMockSigner } from "../src/mock-signer/index.ts";
import { LocalRelay } from "../src/test-relay/relay.ts";

const fixture = "nsec1notarealkeyxxxxxxxx";
const exampleCriteria = readFileSync(new URL("../examples/criteria/example-profile.md", import.meta.url), "utf8");

function profileSlug(label: string): string {
  const raw = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return /^[a-z0-9]/.test(raw) ? raw.slice(0, 48) : "profile";
}

async function expectCriteriaDescribed(page: Page, path: string) {
  const field = page.getByLabel("Criteria file");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  const linked = await field.evaluate((node) => {
    const ids = (node.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
    return ids.map((id) => {
      const element = document.getElementById(id);
      const style = element ? getComputedStyle(element) : null;
      return { id, role: element?.getAttribute("role") ?? "", text: element?.textContent ?? "", color: style?.color ?? "" };
    });
  });
  const text = linked.map((item) => item.text).join(" ");
  expect(text).toContain("A path inside the data directory.");
  expect(text).toContain(path);
  expect(linked.some((item) => item.role === "alert" && item.text.includes(path))).toBe(true);
  await field.focus();
  const paint = await field.evaluate((node) => {
    const style = getComputedStyle(node);
    const probe = document.createElement("span");
    document.body.append(probe);
    probe.style.color = "var(--color-danger-fg)";
    const danger = getComputedStyle(probe).color;
    probe.remove();
    return { border: style.borderTopColor, outline: style.outlineColor, outlineWidth: style.outlineWidth, danger, invalid: node.getAttribute("aria-invalid") };
  });
  expect(paint.invalid).toBe("true");
  expect(paint.border).toBe(paint.danger);
  expect(paint.outlineWidth).toBe("2px");
  expect(paint.outline).toBe(paint.danger);
  const alert = linked.find((item) => item.role === "alert");
  const alertColor = await page.evaluate((id) => {
    const probe = document.createElement("span");
    document.body.append(probe);
    probe.style.color = "var(--color-danger-fg)";
    const danger = getComputedStyle(probe).color;
    probe.remove();
    const node = document.getElementById(id);
    return { color: node ? getComputedStyle(node).color : "", danger };
  }, alert?.id ?? "");
  expect(alertColor.color).toBe(alertColor.danger);
}

function seedCriteria(id: string, file = `${id}.md`) {
  mkdirSync("e2e/run/criteria", { recursive: true });
  writeFileSync(`e2e/run/criteria/${file}`, exampleCriteria.replace("profile_id: example", `profile_id: ${id}`));
}

function screenshotDir(): string | undefined {
  const dir = process.env.SCREENSHOT_DIR?.trim();
  if (!dir) return undefined;
  return dir;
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
}

async function settle(page: Page) {
  await page.evaluate(async () => {
    const pending = () => document.getAnimations().filter((anim) => anim.playState === "running");
    let running = pending();
    while (running.length > 0) {
      await Promise.all(running.map((anim) => anim.finished.catch(() => undefined)));
      running = pending();
    }
  });
}

async function dismissToast(page: Page) {
  const toast = page.locator("[data-sonner-toast]");
  if ((await toast.count()) === 0) return;
  await page.mouse.move(0, 0);
  await expect(toast).toHaveCount(0, { timeout: 8000 });
}

async function shootFull(page: Page, selector: string, file: string) {
  const target = page.locator(selector).first();
  await expect(target).toBeVisible();
  const height = await target.evaluate((node) => {
    const loosen = (element: Element | null) => {
      if (!(element instanceof HTMLElement) || element.dataset.shotStyle !== undefined) return;
      element.dataset.shotStyle = element.getAttribute("style") ?? "";
      element.style.overflow = "visible";
      element.style.height = "auto";
      element.style.maxHeight = "none";
      element.style.minHeight = "0";
      element.style.flex = "none";
    };
    loosen(document.querySelector("main"));
    loosen(document.querySelector(".profile-settings"));
    loosen(document.querySelector(".profile-detail"));
    loosen(node);
    window.scrollTo(0, 0);
    document.querySelector("main")?.scrollTo(0, 0);
    const box = node.getBoundingClientRect();
    return Math.ceil(box.top + window.scrollY + box.height);
  });
  const width = page.viewportSize()?.width ?? 1440;
  await page.setViewportSize({ width, height: Math.max(height + 16, 900) });
  await target.screenshot({ path: file, animations: "disabled" });
  await page.evaluate(() => {
    document.querySelectorAll<HTMLElement>("[data-shot-style]").forEach((element) => {
      const previous = element.dataset.shotStyle ?? "";
      if (previous) element.setAttribute("style", previous);
      else element.removeAttribute("style");
      delete element.dataset.shotStyle;
    });
  });
}

async function shots(page: Page, name: string, kind: "form" | "sheet" | "page" = "form") {
  const shotDir = screenshotDir();
  if (!shotDir) return;
  mkdirSync(shotDir, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    for (const width of [1440, 390]) {
      await setScheme(page, theme);
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      if ((await page.getByTestId("profile-settings").count()) > 0) {
        if (width === 390) await expect(page.locator(".profile-stage")).toBeVisible();
        else await expect(page.locator(".profile-stage")).toHaveCount(0);
      }
      await dismissToast(page);
      if (width === 1440 && name === "settings-detail") {
        await page.getByTestId("add-profile").click();
        await expect(page.getByTestId("profile-create")).toBeVisible();
      }
      if (width === 390 && name === "settings-detail") {
        if ((await page.getByTestId("profile-detail").count()) === 0) {
          if ((await page.getByTestId("profile-back").count()) > 0) {
            await page.getByTestId("profile-back").click();
            await expect(page.getByTestId("profile-list")).toBeVisible();
          }
          await page.getByTestId("profile-row-desk").click();
        }
        await expect(page.getByTestId("profile-detail")).toBeVisible();
      }
      if (width === 390 && (name === "bunker-masked" || name === "remove-notes" || name === "remove-empty")) {
        if ((await page.getByTestId("profile-back").count()) === 0) {
          await page.locator("[data-testid^='profile-row-']").first().click();
        }
        await expect(page.getByTestId("profile-pane").locator(".profile-setup")).toBeVisible();
      }
      if (width === 390 && name === "settings-list") {
        if ((await page.getByTestId("profile-back").count()) > 0) await page.getByTestId("profile-back").click();
        await expect(page.getByTestId("profile-list")).toBeVisible();
        await expect(page.getByTestId("profile-back")).toHaveCount(0);
      }
      if (kind === "sheet" && (await page.getByRole("alertdialog").count()) === 0) {
        if (name.startsWith("remove")) {
          await expect(page.getByTestId("remove-profile")).toBeVisible();
          await page.getByTestId("remove-profile").click();
        }
        if (name === "opt-in-sheet") await page.getByRole("switch", { name: "Allow public relays" }).click();
      }
      await settle(page);
      const file = `${shotDir}/${name}-${theme}-${width}.png`;
      const shot = { path: file, animations: "disabled" as const };
      if (kind === "sheet") {
        await expect(page.getByRole("alertdialog")).toBeVisible();
        await expect.poll(() => page.getByRole("alertdialog").evaluate((dialog) => {
          const style = getComputedStyle(dialog);
          if (Number(style.opacity) < 0.99) return false;
          if (style.transform === "none") return true;
          const parts = style.transform.slice(style.transform.indexOf("(") + 1, -1).split(",").map((part) => Number.parseFloat(part.trim()));
          const ty = parts.length === 6 ? parts[5] : parts[13];
          return ty !== undefined && Math.abs(ty) < 0.5;
        })).toBe(true);
        if (width === 390) {
          const hit = await page.getByRole("alertdialog").evaluate((dialog) => {
            const rect = dialog.getBoundingClientRect();
            const x = rect.left + rect.width / 2;
            const y = rect.top + rect.height / 2;
            const target = document.elementFromPoint(x, y);
            return {
              inSheet: Boolean(target?.closest(".sheet, [role='alertdialog']")),
              inForm: Boolean(target?.closest(".profile-setup")),
              target: target ? `${target.tagName}.${String(target.className)}` : null,
            };
          });
          expect(hit.inSheet, JSON.stringify(hit)).toBe(true);
          expect(hit.inForm, JSON.stringify(hit)).toBe(false);
        }
        await page.screenshot(shot);
      } else if (width === 390 && name === "settings-detail") {
        const pane = page.getByTestId("profile-pane");
        await expect(pane).toBeVisible();
        await expect(page.getByTestId("profile-back")).toBeVisible();
        await settle(page);
        await pane.screenshot(shot);
      } else if (width === 390 && name === "bunker-masked") {
        const form = page.getByTestId("profile-pane").locator("[data-testid='profile-detail'], [data-testid='profile-create']").first();
        await expect(form).toBeVisible();
        await settle(page);
        await form.screenshot(shot);
      } else if (width === 1440) {
        const frame = (await page.locator(".profile-settings").count()) > 0 ? ".profile-settings" : "main";
        await shootFull(page, frame, file);
      } else {
        await page.screenshot({ ...shot, fullPage: true });
      }
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await setScheme(page, "light");
  if ((await page.getByTestId("profile-settings").count()) > 0) {
    await expect(page.locator(".profile-stage")).toHaveCount(0);
  }
  if (kind === "sheet" && (await page.getByRole("alertdialog").count()) === 0) {
    if (name.startsWith("remove")) await page.getByTestId("remove-profile").click();
    if (name === "opt-in-sheet") await page.getByRole("switch", { name: "Allow public relays" }).click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
  }
}

async function axe(page: Page, label: string) {
  for (const theme of ["light", "dark"] as const) {
    await setScheme(page, theme);
    const results = await new AxeBuilder({ page }).analyze();
    const blocking = results.violations.filter((item) => item.impact === "serious" || item.impact === "critical");
    expect(blocking, `${label} ${theme}\n${JSON.stringify(blocking, null, 2)}`).toEqual([]);
  }
}

async function emptyProfiles(page: Page) {
  await page.evaluate(async () => {
    const session = (await fetch("/api/session").then((response) => response.json())) as { token: string };
    const listed = (await fetch("/api/profiles").then((response) => response.json())) as { id: string }[];
    for (const item of listed) {
      await fetch(`/api/profiles/${item.id}`, {
        method: "DELETE",
        headers: { "x-csrf-token": session.token },
      });
    }
  });
}

async function createProfile(page: Page, label: string, npub: string, relayUrl: string) {
  const id = profileSlug(label);
  seedCriteria(id);
  await page.evaluate(
    async ({ label, npub, relayUrl, criteriaPath }) => {
      const session = (await fetch("/api/session").then((response) => response.json())) as { token: string };
      const response = await fetch("/api/profiles", {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": session.token },
        body: JSON.stringify({
          label,
          npub,
          signer: { kind: "nip07" },
          criteriaPath,
          relays: [relayUrl],
        }),
      });
      if (!response.ok) throw new Error(await response.text());
    },
    { label, npub, relayUrl, criteriaPath: `criteria/${id}.md` },
  );
}

async function grab(page: Page, name: string) {
  const dir = screenshotDir();
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const width = page.viewportSize()?.width ?? 1440;
  for (const theme of ["light", "dark"] as const) {
    await setScheme(page, theme);
    await page.screenshot({ path: `${dir}/${name}-${theme}-${width}.png`, animations: "disabled" });
  }
  await setScheme(page, "light");
}

test("profile setup covers the form, the opt-in, and removal", async ({ page }) => {
  test.setTimeout(300_000);
  const relay = new LocalRelay();
  const url = await relay.start();
  const signer = createMockSigner({ NOSTR_SCHEDULER_MODE: "test" });
  const other = createMockSigner({ NOSTR_SCHEDULER_MODE: "test" });
  await page.goto("/");
  await emptyProfiles(page);
  await page.reload();
  await expect(page.getByTestId("setup-start")).toBeFocused();
  await expect(page.getByRole("heading", { name: "Scheduler" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Sections" })).toHaveCount(0);
  await expect(page.getByLabel("Criteria file")).toHaveCount(0);
  await shots(page, "first-run-empty");
  await axe(page, "first run");
  await page.getByTestId("setup-start").click();
  await expect(page.getByRole("heading", { name: "Your profile" })).toBeVisible();

  await page.getByLabel("Profile name").fill("Desk");
  await page.getByLabel("Public identity (npub)").fill("hello");
  await page.getByTestId("setup-continue").click();
  const badNpub = page.getByLabel("Public identity (npub)");
  await expect(badNpub).toHaveAttribute("aria-invalid", "true");
  await expect(badNpub).toHaveAttribute("aria-describedby", /profile-npub-error/);
  await expect(page.locator("#profile-npub-error")).toHaveText("That isn't an npub. It starts with npub1.");
  await shots(page, "error-npub");
  await page.getByLabel("Public identity (npub)").fill(signer.pubkey);
  await page.getByTestId("setup-continue").click();
  await expect(page.locator("#profile-npub-error")).toHaveText("That looks like a hex key. Paste the npub instead.");
  await expect(page.getByLabel("Public identity (npub)")).toHaveAttribute("aria-invalid", "true");
  await shots(page, "error-hex");

  await page.getByLabel("Profile name").fill(`keep ${fixture} out`);
  await expect(page.getByLabel("Profile name")).toHaveValue("");
  const secretAlert = page.locator("#profile-name-error");
  await expect(secretAlert).toBeVisible();
  await expect(secretAlert).toContainText("private key");
  await expect(page.getByLabel("Profile name")).toBeFocused();
  const secretPaint = await secretAlert.evaluate((node) => {
    const probe = document.createElement("span");
    document.body.append(probe);
    probe.style.color = "var(--color-danger-fg)";
    const expected = getComputedStyle(probe).color;
    probe.remove();
    return { color: getComputedStyle(node).color, expected };
  });
  expect(secretPaint.color).toBe(secretPaint.expected);
  await shots(page, "secret-block");
  await page.getByLabel("Profile name").fill("Desk");
  await page.getByLabel("Public identity (npub)").fill(signer.npub);
  await expect(page.getByTestId("npub-settled")).toBeVisible();
  await page.getByTestId("setup-continue").click();
  await page.getByTestId("save-profile").click();
  const signerGroup = page.getByRole("radiogroup", { name: "Signing method" });
  await expect(signerGroup).toHaveAttribute("aria-invalid", "true");
  await expect(signerGroup).toHaveAttribute("aria-describedby", "signer-kind-error");
  await expect(page.locator("#signer-kind-error")).toHaveText("Choose a signing method.");
  await page.getByRole("radio", { name: "Remote signer (bunker)" }).click();
  await expect(page.getByTestId("signer-status")).toHaveText("Not paired. You can pair it after this profile is saved.");
  await expect(page.getByLabel("Bunker link")).toHaveCount(0);
  await page.getByRole("radio", { name: "Browser extension" }).click();
  await expect(page.getByTestId("signer-status")).toHaveText("Not connected yet. It will be used later, on Sign.");
  await expect(page.getByText("Relays can be set after save.")).toBeVisible();
  await expect(page.getByText("Relay settings", { exact: true })).toHaveCount(0);
  const savePaint = await page.getByTestId("save-profile").evaluate((node) => {
    const probe = document.createElement("span");
    document.body.append(probe);
    probe.style.color = "var(--color-accent)";
    const accent = getComputedStyle(probe).color;
    probe.remove();
    return { background: getComputedStyle(node).backgroundColor, accent };
  });
  expect(savePaint.background).toBe(savePaint.accent);
  await page.getByTestId("save-profile").click();
  await expect(page.getByRole("navigation", { name: "Sections" })).toBeVisible();
  await page.getByTestId("profile").click();
  await page.getByTestId("manage-profiles").click();
  await expect(page.getByTestId("profile-settings")).toBeVisible();

  await page.getByRole("textbox", { name: "Relay", exact: true }).fill("https://nope.example");
  await page.getByTestId("add-relay").click();
  await expect(page.getByTestId("relay-warning")).toHaveText("Relay addresses start with ws:// or wss://.");
  await shots(page, "error-relay");
  await page.getByRole("textbox", { name: "Relay", exact: true }).fill("ws://127.0.0.1:9");
  await page.getByTestId("add-relay").click();
  await expect(page.getByText("Can't reach this relay right now.")).toBeVisible();
  await shots(page, "error-unreachable");
  await page.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("No relays yet.")).toBeVisible();
  await shots(page, "empty-relays");

  const nip65 = page.locator("#nip65-switch");
  const publicRelays = page.locator("#public-switch");
  await expect(nip65).not.toBeChecked();
  await shots(page, "nip65-off");
  await nip65.click();
  await expect(nip65).toBeChecked();
  await shots(page, "nip65-on");
  await nip65.click();
  await expect(nip65).not.toBeChecked();

  await publicRelays.click();
  await expect(publicRelays).not.toBeChecked();
  await expect(page.getByText(`Allow public relays for Desk?`)).toBeVisible();
  await shots(page, "opt-in-sheet", "sheet");
  await page.getByRole("button", { name: "Keep them off" }).click();
  await expect(publicRelays).not.toBeChecked();
  await expect(publicRelays).toBeFocused();
  await publicRelays.click();
  await page.getByRole("button", { name: "Allow public relays" }).click();
  await expect(publicRelays).toBeChecked();
  await expect(publicRelays).toBeFocused();
  await page.getByRole("textbox", { name: "Relay", exact: true }).fill("wss://relay.example");
  await page.getByTestId("add-relay").click();
  await expect(page.getByText("Public", { exact: true })).toBeVisible();
  const badgePaint = await page.locator(".public-badge").evaluate((node) => {
    const probe = document.createElement("span");
    document.body.append(probe);
    const read = (name: string) => {
      probe.style.color = `var(${name})`;
      return getComputedStyle(probe).color;
    };
    const fg = read("--color-status-warning-fg");
    const bg = read("--color-status-warning-bg");
    probe.remove();
    const style = getComputedStyle(node);
    return { color: style.color, background: style.backgroundColor, fg, bg };
  });
  expect(badgePaint.color).toBe(badgePaint.fg);
  expect(badgePaint.background).toBe(badgePaint.bg);
  await shots(page, "public-relay");
  await page.getByRole("switch", { name: "Allow public relays" }).click();
  await expect(page.getByText("Off: public relays not allowed")).toBeVisible();
  await shots(page, "public-off");
  await page.getByRole("button", { name: "Remove" }).click();

  await page.getByRole("textbox", { name: "Relay", exact: true }).fill(url);
  await page.getByTestId("add-relay").click();
  await expect(page.getByTestId("relay-row")).toContainText(url);
  await shots(page, "relays-loopback");
  await shots(page, "first-run-filled");
  await page.getByTestId("save-profile").click();
  await expect(page.getByTestId("relay-row")).toContainText(url);
  await page.getByLabel("Criteria file").fill("missing.md");
  await page.getByLabel("Criteria file").blur();
  await expect(page.getByText("No file at missing.md. Copy examples/criteria/example-profile.md to that path and set profile_id to desk.")).toBeVisible();
  await expectCriteriaDescribed(page, "missing.md");
  await shots(page, "error-criteria-missing");
  mkdirSync("e2e/run/criteria", { recursive: true });
  writeFileSync("e2e/run/criteria/demo.md", exampleCriteria);
  await page.getByLabel("Criteria file").fill("criteria/demo.md");
  await page.getByLabel("Criteria file").blur();
  await expect(page.getByText("criteria/demo.md has profile_id example. Set profile_id to desk and save again.")).toBeVisible();
  await expectCriteriaDescribed(page, "criteria/demo.md");
  await shots(page, "error-criteria");
  await page.getByLabel("Criteria file").fill("");
  const addChrome = await page.getByTestId("add-profile").evaluate((node) => {
    const style = getComputedStyle(node);
    const probe = document.createElement("span");
    document.body.append(probe);
    probe.style.color = "var(--color-text)";
    const text = getComputedStyle(probe).color;
    probe.style.backgroundColor = "var(--color-surface)";
    const surface = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return {
      classes: node.className,
      direction: style.flexDirection,
      shadow: style.boxShadow,
      background: style.backgroundColor,
      color: style.color,
      text,
      surface,
    };
  });
  expect(addChrome.classes).toContain("inline-flex");
  expect(addChrome.classes).toContain("button-outline");
  expect(addChrome.direction).toBe("row");
  expect(addChrome.shadow).not.toBe("none");
  expect(addChrome.background).toBe(addChrome.surface);
  expect(addChrome.color).toBe(addChrome.text);
  await page.setViewportSize({ width: 1440, height: 900 });
  const listWidth = await page.getByTestId("profile-list").evaluate((node) => Math.round(node.getBoundingClientRect().width));
  expect(listWidth).toBe(280);
  await shots(page, "settings-list", "page");
  await page.setViewportSize({ width: 390, height: 844 });
  if ((await page.getByTestId("profile-pane").count()) === 0) await page.getByTestId("profile-row-desk").click();
  await expect(page.getByTestId("profile-pane")).toBeVisible();
  await shots(page, "settings-detail", "form");
  await page.setViewportSize({ width: 390, height: 844 });
  if ((await page.getByTestId("profile-pane").count()) === 0) await page.getByTestId("profile-row-desk").click();
  await expect(page.getByTestId("profile-pane")).toBeVisible();
  await page.evaluate(() => {
    delete document.documentElement.dataset.paneTravel;
  });
  await page.getByTestId("profile-back").click();
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.paneTravel ?? "")).toBe("1");
  await expect(page.getByTestId("profile-list")).toBeVisible();
  await expect(page.getByTestId("profile-pane")).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(async () => {
    const session = (await fetch("/api/session").then((response) => response.json())) as { token: string };
    const headers = { "content-type": "application/json", "x-csrf-token": session.token };
    const rows = (await fetch("/api/items?profileId=desk").then((response) => response.json())) as { id: string; status: string }[];
    for (const item of rows) {
      if (["approved", "signed", "queued", "failed"].includes(item.status)) {
        await fetch(`/api/items/${item.id}/discard`, { method: "POST", headers, body: JSON.stringify({ reason: "clear" }) });
      }
    }
  });
  await page.waitForTimeout(400);
  await page.getByTestId("remove-profile").click();
  await expect(page.getByText("This profile has no queued or signed notes.")).toBeVisible();
  await shots(page, "remove-empty", "sheet");
  await page.getByRole("button", { name: "Keep it" }).click();
  await expect(page.getByTestId("remove-profile")).toBeFocused();

  const waiting = await page.evaluate(async (profileId) => {
    const session = (await fetch("/api/session").then((response) => response.json())) as { token: string };
    const headers = { "content-type": "application/json", "x-csrf-token": session.token };
    const composed = await fetch("/api/compose", {
      method: "POST",
      headers,
      body: JSON.stringify({
        profileId,
        draft: { type: "note", content: "Queued from the test", proposedFireAt: Math.floor(Date.now() / 1000) + 3600 },
      }),
    });
    if (!composed.ok) throw new Error(await composed.text());
    return fetch("/api/sign/nip07/next", {
      method: "POST",
      headers,
      body: JSON.stringify({ profileId }),
    }).then((response) => response.json() as Promise<{ itemId: string; unsigned: { kind: 1; pubkey: string; created_at: number; tags: string[][]; content: string } }>);
  }, "desk");
  const signed = await signer.signEvent({
    kind: 1,
    pubkey: signer.pubkey,
    created_at: waiting.unsigned.created_at,
    tags: waiting.unsigned.tags,
    content: waiting.unsigned.content,
  } as unknown as Parameters<typeof signer.signEvent>[0]);
  await page.evaluate(async ({ itemId, event }) => {
    const session = (await fetch("/api/session").then((response) => response.json())) as { token: string };
    await fetch("/api/sign/nip07/submit", {
      method: "POST",
      headers: { "content-type": "application/json", "x-csrf-token": session.token },
      body: JSON.stringify({ itemId, event }),
    });
  }, { itemId: waiting.itemId, event: signed });
  await page.reload();
  await page.getByTestId("profile").click();
  await page.getByTestId("manage-profiles").click();
  await page.getByTestId("profile-row-desk").click();
  await page.getByTestId("remove-profile").click();
  await expect(page.getByText("This discards 1 queued or signed note for this profile.")).toBeVisible();
  await shots(page, "remove-notes", "sheet");
  await grab(page, "remove-one-sheet");
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove profile" }).click();
  await expect(page.getByTestId("setup-start")).toBeFocused();
  await grab(page, "remove-one-after");
  await expect(page.getByRole("heading", { name: "Scheduler" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Sections" })).toHaveCount(0);
  await shots(page, "first-run-return");

  await emptyProfiles(page);
  await createProfile(page, "Desk", signer.npub, url);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByTestId("profile").click();
  await page.getByTestId("manage-profiles").click();
  await page.getByTestId("profile-row-desk").click();
  await page.getByTestId("remove-profile").click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await grab(page, "remove-one-sheet");
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove profile" }).click();
  await expect(page.getByTestId("setup-start")).toBeFocused();
  await expect(page.getByRole("navigation", { name: "Sections" })).toHaveCount(0);
  await grab(page, "remove-one-after");

  for (const width of [1440, 390] as const) {
    await emptyProfiles(page);
    await createProfile(page, "Desk", signer.npub, url);
    await createProfile(page, "Field", other.npub, url);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.reload();
    await page.getByTestId("profile").click();
    await page.getByTestId("manage-profiles").click();
    if (width === 390) await page.getByTestId("profile-row-desk").click();
    await page.getByTestId("remove-profile").click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await grab(page, "remove-two-sheet");
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove profile" }).click();
    await expect(page.locator("#section-title")).toBeFocused();
    await expect(page.getByRole("navigation", { name: "Sections" })).toBeVisible();
    await grab(page, "remove-two-after");
  }
  await emptyProfiles(page);
  await createProfile(page, "Other", other.npub, url);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await page.getByTestId("profile").click();
  await page.getByTestId("manage-profiles").click();
  await page.getByTestId("add-profile").click();
  await page.getByLabel("Label").fill("Copy");
  await page.getByLabel("npub", { exact: true }).fill(other.npub);
  await page.getByRole("radio", { name: "Android signer (NIP-55)" }).click();
  await page.getByTestId("save-profile").click();
  const duplicate = page.getByLabel("npub", { exact: true });
  await expect(duplicate).toHaveAttribute("aria-invalid", "true");
  const duplicateDescribed = (await duplicate.getAttribute("aria-describedby")) ?? "";
  const duplicateId = duplicateDescribed.split(/\s+/).find((id) => id.endsWith("-error"));
  await expect(page.locator(`#${duplicateId}`)).toContainText("This npub already has a profile: Other.");
  await settle(page);
  await shots(page, "error-duplicate");
  await axe(page, "settings");
  await relay.stop();
});

test("the settings list keeps the current profile in full ink", async ({ page }) => {
  const relay = new LocalRelay();
  const url = await relay.start();
  const first = createMockSigner({ NOSTR_SCHEDULER_MODE: "test" });
  const second = createMockSigner({ NOSTR_SCHEDULER_MODE: "test" });
  await page.goto("/");
  await emptyProfiles(page);
  seedCriteria("desk");
  seedCriteria("field");
  await page.evaluate(
    async ({ firstNpub, secondNpub, relayUrl }) => {
      const session = (await fetch("/api/session").then((response) => response.json())) as { token: string };
      const headers = { "content-type": "application/json", "x-csrf-token": session.token };
      for (const [label, npub, criteriaPath] of [
        ["Desk", firstNpub, "criteria/desk.md"],
        ["Field", secondNpub, "criteria/field.md"],
      ] as const) {
        await fetch("/api/profiles", {
          method: "POST",
          headers,
          body: JSON.stringify({
            label,
            npub,
            signer: { kind: "nip07" },
            criteriaPath,
            relays: [relayUrl],
          }),
        });
      }
    },
    { firstNpub: first.npub, secondNpub: second.npub, relayUrl: url },
  );
  await page.reload();
  await page.getByTestId("profile").click();
  await page.getByTestId("manage-profiles").click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await dismissToast(page);
  const listWidth = await page.getByTestId("profile-list").evaluate((node) => Math.round(node.getBoundingClientRect().width));
  expect(listWidth).toBe(280);
  const rowPaint = await page.getByTestId("profile-list").evaluate((list) => {
    const probe = document.createElement("span");
    document.body.append(probe);
    probe.style.color = "var(--color-text)";
    const ink = getComputedStyle(probe).color;
    probe.style.color = "var(--color-muted)";
    const muted = getComputedStyle(probe).color;
    probe.remove();
    return [...list.querySelectorAll<HTMLElement>(".profile-row")].map((row) => {
      const style = getComputedStyle(row);
      return { current: row.classList.contains("is-current"), weight: style.fontWeight, color: style.color, ink, muted };
    });
  });
  expect(rowPaint).toHaveLength(2);
  const current = rowPaint.find((row) => row.current);
  const quietRow = rowPaint.find((row) => !row.current);
  expect(current?.weight).toBe("600");
  expect(current?.color).toBe(current?.ink);
  expect(quietRow?.weight).toBe("400");
  expect(quietRow?.color).toBe(quietRow?.muted);
  const quiet = page.locator(".profile-row:not(.is-current)");
  await quiet.hover();
  const hover = await quiet.evaluate((node) => {
    const probe = document.createElement("span");
    document.body.append(probe);
    probe.style.backgroundColor = "var(--color-surface)";
    const expected = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return { background: getComputedStyle(node).backgroundColor, expected };
  });
  expect(hover.background).toBe(hover.expected);
  const dir = screenshotDir();
  if (dir) {
    mkdirSync(dir, { recursive: true });
    await page.locator(".profile-settings").screenshot({ path: `${dir}/settings-list-two-light-1440.png`, animations: "disabled" });
  }
  await relay.stop();
});

test("a pasted private key on a profile field uses a danger border and returns to the accent ring", async ({ page }) => {
  await page.goto("/");
  await emptyProfiles(page);
  await page.reload();
  const field = page.getByLabel("Profile name");
  await field.fill(fixture);
  await expect(page.getByRole("alert")).toContainText("private key");
  await expect(field).toBeFocused();
  const danger = await field.evaluate(readField);
  expect(danger.durations.every((value) => Math.abs(value - 0.12) < 0.01)).toBe(true);
  await expect.poll(async () => (await field.evaluate(readField)).borderColor).toBe(danger.danger);
  await expect.poll(async () => (await field.evaluate(readField)).borderWidth).toBe("1px");
  await expect.poll(async () => (await field.evaluate(readField)).outlineColor).toBe(danger.danger);
  await expect.poll(async () => (await field.evaluate(readField)).outlineWidth).toBe("2px");
  await field.blur();
  const resting = await field.evaluate(readField);
  expect(resting.borderColor).toBe(resting.danger);
  expect(resting.outlineStyle).toBe("none");
  await field.focus();
  await secretShots(page, field, "secret-profile");
  await field.fill("Desk");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await field.focus();
  const cleared = await field.evaluate(readField);
  expect(cleared.durations.every((value) => Math.abs(value - 0.12) < 0.01)).toBe(true);
  await expect.poll(async () => {
    const paint = await field.evaluate(readField);
    return paint.outlineColor === paint.focus && paint.borderColor !== paint.danger && paint.outlineWidth === "2px";
  }).toBe(true);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await field.fill(fixture);
  await expect(page.getByRole("alert")).toBeVisible();
  await expect.poll(async () => (await field.evaluate(readField)).borderColor).toBe(danger.danger);
  const reduced = await field.evaluate(readField);
  expect(reduced.durations.every((value) => value <= 0.001)).toBe(true);
});

function readField(node: Element) {
  const style = getComputedStyle(node);
  const probe = document.createElement("span");
  document.body.append(probe);
  const colorOf = (name: string) => {
    probe.style.color = `var(${name})`;
    return getComputedStyle(probe).color;
  };
  const durations = style.transitionDuration.split(",").map((part) => {
    const text = part.trim();
    if (text.endsWith("ms")) return Number.parseFloat(text) / 1000;
    return Number.parseFloat(text);
  });
  const paint = {
    borderColor: style.borderTopColor,
    borderWidth: style.borderTopWidth,
    outlineColor: style.outlineColor,
    outlineWidth: style.outlineWidth,
    outlineStyle: style.outlineStyle,
    durations,
    danger: colorOf("--color-danger-fg"),
    focus: colorOf("--color-focus"),
  };
  probe.remove();
  return paint;
}

async function shotAround(page: Page, field: ReturnType<Page["locator"]>, path: string) {
  const box = await field.boundingBox();
  if (!box) return;
  const pad = 12;
  await page.screenshot({
    path,
    animations: "disabled",
    clip: {
      x: Math.max(0, box.x - pad),
      y: Math.max(0, box.y - pad),
      width: box.width + pad * 2,
      height: box.height + pad * 2,
    },
  });
}

async function secretShots(page: Page, field: ReturnType<Page["locator"]>, name: string) {
  const dir = screenshotDir();
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    for (const width of [1440, 390]) {
      await setScheme(page, theme);
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await field.focus();
      await shotAround(page, field, `${dir}/${name}-focused-${theme}-${width}.png`);
      await field.blur();
      await shotAround(page, field, `${dir}/${name}-unfocused-${theme}-${width}.png`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await setScheme(page, "light");
  await page.evaluate(() => {
    document.documentElement.style.removeProperty("--motion-duration-fast");
    document.documentElement.style.removeProperty("--motion-duration-base");
  });
}

test("a bunker link is masked and the secret is not in the page", async ({ page }) => {
  const secret = "pairing-secret-value";
  const remote = "cd".repeat(32);
  const signer = createMockSigner({ NOSTR_SCHEDULER_MODE: "test" });
  const bunkerUri = `bunker://${remote}?relay=${encodeURIComponent("wss://relay.example")}&secret=${secret}`;
  await page.goto("/");
  await emptyProfiles(page);
  seedCriteria("bunker");
  await page.evaluate(
    async ({ npub, bunkerUri: uri }) => {
      const session = (await fetch("/api/session").then((response) => response.json())) as { token: string };
      await fetch("/api/profiles", {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": session.token },
        body: JSON.stringify({
          label: "Bunker",
          npub,
          signer: { kind: "nip46", bunkerUri: uri },
          criteriaPath: "criteria/bunker.md",
          relays: ["ws://127.0.0.1:9"],
        }),
      });
    },
    { npub: signer.npub, bunkerUri },
  );
  await page.reload();
  await page.getByTestId("profile").click();
  await page.getByTestId("manage-profiles").click();
  await expect(page.getByTestId("bunker-masked")).toHaveText(`bunker://${remote.slice(0, 8)}…${remote.slice(-4)}`);
  await expect(page.locator("body")).not.toContainText(secret);
  await expect(page.getByTestId("pair-state")).toHaveText("Paired");
  await shots(page, "bunker-masked");
  await page.getByTestId("pair-again").click();
  await expect(page.getByLabel("Bunker link")).toHaveValue("");
  await expect(page.getByTestId("pair-state")).toHaveText("Not paired");
  await expect(page.locator("body")).not.toContainText(secret);
});

test("an Amber QR photo fills the bunker link", async ({ page }) => {
  const relay = new LocalRelay();
  const url = await relay.start();
  const signer = createMockSigner({ NOSTR_SCHEDULER_MODE: "test" });
  const remote = "cd".repeat(32);
  const secret = "pairing-secret-value";
  const bunkerUri = `bunker://${remote}?relay=${encodeURIComponent("wss://relay.example")}&secret=${secret}`;
  mkdirSync("e2e/run", { recursive: true });
  await QRCode.toFile("e2e/run/amber-bunker.png", bunkerUri, { type: "png", margin: 1, width: 280 });
  await QRCode.toFile("e2e/run/amber-nostrconnect.png", `nostrconnect://${remote}?relay=${encodeURIComponent("wss://relay.example")}&secret=${secret}`, {
    type: "png",
    margin: 1,
    width: 280,
  });
  await page.goto("/");
  await emptyProfiles(page);
  await createProfile(page, "Desk", signer.npub, url);
  await page.reload();
  await page.getByTestId("profile").click();
  await page.getByTestId("manage-profiles").click();
  await page.getByTestId("add-profile").click();
  await page.getByRole("radio", { name: "Bunker (NIP-46)" }).click();
  await expect(page.getByTestId("scan-bunker-qr")).toBeVisible();
  await page.getByTestId("bunker-qr-file").setInputFiles("e2e/run/amber-nostrconnect.png");
  await expect(page.getByText("That QR is for Amber to scan. Open Amber's bunker QR instead.")).toBeVisible();
  await page.getByTestId("bunker-qr-file").setInputFiles("e2e/run/amber-bunker.png");
  await expect(page.getByLabel("Bunker link")).toHaveValue(bunkerUri);
  await relay.stop();
});

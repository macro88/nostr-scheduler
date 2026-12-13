import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { LOGIN_CONNECT_TTL_SECONDS, loginConnectExpired, loginConnectRelays } from "../src/auth/connect.ts";
import { npubFromPubkey } from "../src/domain/bech32.ts";
import { unixSeconds } from "../src/domain/brand.ts";
import { createApp } from "../src/http/app.ts";
import { answerNostrConnect, createMockSigner } from "../src/mock-signer/index.ts";
import { LocalRelay } from "../src/test-relay/relay.ts";

const host = "127.0.0.1:4173";
const dirs: string[] = [];
const closers: Array<() => void | Promise<void>> = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sched-connect-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function open(options: Parameters<typeof createApp>[0]) {
  const app = createApp(options);
  closers.push(app.close);
  return app;
}

async function post(app: ReturnType<typeof createApp>["app"], path: string, payload: unknown) {
  return app.request(`http://${host}${path}`, {
    method: "POST",
    headers: { host, "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

async function withRelays<T>(url: string | undefined, run: () => Promise<T>): Promise<T> {
  const previous = process.env.NOSTR_SCHEDULER_CONNECT_RELAYS;
  if (url === undefined) delete process.env.NOSTR_SCHEDULER_CONNECT_RELAYS;
  else process.env.NOSTR_SCHEDULER_CONNECT_RELAYS = url;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.NOSTR_SCHEDULER_CONNECT_RELAYS;
    else process.env.NOSTR_SCHEDULER_CONNECT_RELAYS = previous;
  }
}

async function waitForSubscription(relay: LocalRelay): Promise<void> {
  const start = Date.now();
  while (relay.subscriptionCount() < 1) {
    if (Date.now() - start > 2000) throw new Error("relay subscription did not open");
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

describe("login connect relays", () => {
  test("uses two public relays when the env is unset", () => {
    expect(loginConnectRelays({ NOSTR_SCHEDULER_MODE: "production" })).toEqual(["wss://relay.damus.io", "wss://nos.lol"]);
  });

  test("reads a comma-separated relay list", () => {
    expect(
      loginConnectRelays({
        NOSTR_SCHEDULER_MODE: "production",
        NOSTR_SCHEDULER_CONNECT_RELAYS: "wss://relay.example, wss://nos.lol",
      }),
    ).toEqual(["wss://relay.example", "wss://nos.lol"]);
  });

  test("test mode rejects a public relay and accepts loopback", () => {
    expect(() => loginConnectRelays({ NOSTR_SCHEDULER_MODE: "test" })).toThrow(/loopback/);
    expect(loginConnectRelays({ NOSTR_SCHEDULER_MODE: "test", NOSTR_SCHEDULER_CONNECT_RELAYS: "ws://127.0.0.1:9" })).toEqual([
      "ws://127.0.0.1:9",
    ]);
  });

  test("expires a pending connect after five minutes", () => {
    const created = 1_700_000_000;
    expect(loginConnectExpired(created, created + LOGIN_CONNECT_TTL_SECONDS - 1)).toBe(false);
    expect(loginConnectExpired(created, created + LOGIN_CONNECT_TTL_SECONDS)).toBe(true);
  });
});

describe("nostr connect login", () => {
  test("connect returns a nostrconnect URI without a profile", async () => {
    await withRelays("ws://127.0.0.1:9", async () => {
      const { app } = open({ dataDir: tempDir() });
      const response = await post(app, "/api/auth/connect", {});
      expect(response.status).toBe(200);
      const body = (await response.json()) as { pendingId: string; connectUri: string; relays: string[] };
      expect(body.pendingId.length).toBeGreaterThan(0);
      expect(body.relays).toEqual(["ws://127.0.0.1:9"]);
      const parsed = new URL(body.connectUri);
      expect(parsed.protocol).toBe("nostrconnect:");
      expect(parsed.searchParams.get("perms")).toBe("sign_event:1,sign_event:27235");
      expect(parsed.searchParams.get("relay")).toBe("ws://127.0.0.1:9");
      expect(parsed.searchParams.get("secret")?.length).toBeGreaterThan(0);
      expect(JSON.stringify(body)).not.toContain("bunker://");
    });
  });

  test("an Amber approval mints the same session shape as verify", async () => {
    const relay = new LocalRelay();
    const url = await relay.start();
    closers.push(() => relay.stop());
    const user = createMockSigner();
    await withRelays(url, async () => {
      const { app } = open({ dataDir: tempDir(), now: () => unixSeconds(1_700_000_000) });
      const started = await post(app, "/api/auth/connect", {});
      expect(started.status).toBe(200);
      const issued = (await started.json()) as { pendingId: string; connectUri: string };
      const awaiting = post(app, "/api/auth/connect/await", { pendingId: issued.pendingId, npub: user.npub });
      await waitForSubscription(relay);
      const bunker = await answerNostrConnect(issued.connectUri, process.env, user);
      closers.push(() => bunker.close());
      const verified = await awaiting;
      expect(verified.status).toBe(200);
      const body = (await verified.json()) as { token: string; npub: string; tenantId: string };
      expect(body.npub).toBe(user.npub);
      expect(body.npub).toBe(npubFromPubkey(bunker.pubkey));
      expect(body.tenantId).toBe("local");
      expect(body.token.length).toBeGreaterThan(0);
      expect(verified.headers.get("set-cookie") ?? "").toContain(`ns_session=${body.token}`);
      expect(JSON.stringify(body)).not.toContain("bunker://");
      expect(bunker.permissions).toEqual(["sign_event:1,sign_event:27235"]);
    });
  });

  test("a different npub is rejected", async () => {
    const relay = new LocalRelay();
    const url = await relay.start();
    closers.push(() => relay.stop());
    const user = createMockSigner();
    const other = createMockSigner();
    await withRelays(url, async () => {
      const { app } = open({ dataDir: tempDir(), now: () => unixSeconds(1_700_000_000) });
      const started = await post(app, "/api/auth/connect", { npub: other.npub });
      const issued = (await started.json()) as { pendingId: string; connectUri: string };
      const awaiting = post(app, "/api/auth/connect/await", { pendingId: issued.pendingId });
      await waitForSubscription(relay);
      const bunker = await answerNostrConnect(issued.connectUri, process.env, user);
      closers.push(() => bunker.close());
      const verified = await awaiting;
      expect(verified.status).toBe(401);
      expect(await verified.json()).toEqual({ error: "bunker_mismatch" });
    });
  });

  test("a closed first relay still lets Amber approve on the next relay", async () => {
    const relay = new LocalRelay();
    const url = await relay.start();
    closers.push(() => relay.stop());
    const user = createMockSigner();
    await withRelays(`ws://127.0.0.1:1,${url}`, async () => {
      const { app } = open({ dataDir: tempDir(), now: () => unixSeconds(1_700_000_000) });
      const started = await post(app, "/api/auth/connect", {});
      const issued = (await started.json()) as { pendingId: string; connectUri: string; relays: string[] };
      expect(issued.relays[0]).toBe("ws://127.0.0.1:1");
      const awaiting = post(app, "/api/auth/connect/await", { pendingId: issued.pendingId, npub: user.npub });
      await waitForSubscription(relay);
      const bunker = await answerNostrConnect(issued.connectUri, process.env, user);
      closers.push(() => bunker.close());
      const verified = await awaiting;
      expect(verified.status).toBe(200);
      expect(((await verified.json()) as { npub: string }).npub).toBe(user.npub);
    });
  });

  test("an unknown code and an expired code are rejected", async () => {
    await withRelays("ws://127.0.0.1:9", async () => {
      let clock = 1_700_000_000;
      const { app } = open({ dataDir: tempDir(), now: () => unixSeconds(clock) });
      const unknown = await post(app, "/api/auth/connect/await", { pendingId: "missing" });
      expect(unknown.status).toBe(400);
      expect(await unknown.json()).toEqual({ error: "unknown_connect" });
      const started = await post(app, "/api/auth/connect", {});
      const issued = (await started.json()) as { pendingId: string };
      clock += LOGIN_CONNECT_TTL_SECONDS;
      const expired = await post(app, "/api/auth/connect/await", { pendingId: issued.pendingId });
      expect(expired.status).toBe(400);
      expect(await expired.json()).toEqual({ error: "connect_expired" });
    });
  });
});

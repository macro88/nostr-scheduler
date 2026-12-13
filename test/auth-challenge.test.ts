import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { npubFromPubkey } from "../src/domain/bech32.ts";
import { unixSeconds } from "../src/domain/brand.ts";
import type { EventTag } from "../src/domain/types.ts";
import { createApp } from "../src/http/app.ts";
import { createMockSigner, startMockBunker } from "../src/mock-signer/index.ts";
import { LocalRelay } from "../src/test-relay/relay.ts";
import { readIssuedChallenge, signIssuedChallenge, type IssuedChallenge } from "./auth-http.ts";

const host = "127.0.0.1:4173";
const dirs: string[] = [];
const closers: Array<() => void> = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sched-auth-"));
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

async function post(
  app: ReturnType<typeof createApp>["app"],
  path: string,
  payload: unknown,
  headers?: Record<string, string>,
) {
  return app.request(`http://${host}${path}`, {
    method: "POST",
    headers: { host, "content-type": "application/json", ...headers },
    body: JSON.stringify(payload),
  });
}

async function challengeFor(app: ReturnType<typeof createApp>["app"], npub: string, headers?: Record<string, string>) {
  const response = await post(app, "/api/auth/challenge", { npub }, headers);
  expect(response.status).toBe(200);
  return readIssuedChallenge(await response.json());
}

function loginProof(signer: ReturnType<typeof createMockSigner>, issued: IssuedChallenge) {
  return {
    npub: signer.npub,
    challengeId: issued.challengeId,
    signature: signIssuedChallenge(signer, issued),
  };
}

describe("nostr challenge login", () => {
  test("a valid signature creates a session", async () => {
    const now = 1_700_000_000;
    const { app } = open({ dataDir: tempDir(), now: () => unixSeconds(now) });
    const signer = createMockSigner();
    const issued = await challengeFor(app, signer.npub);
    expect(issued.verifyUrl).toBe(`http://${host}/api/auth/verify`);
    expect(issued.method).toBe("POST");
    expect(issued.event).toEqual({
      kind: 27235,
      pubkey: signer.pubkey,
      created_at: now,
      content: "",
      tags: [
        ["u", issued.verifyUrl],
        ["method", "POST"],
        ["challenge", issued.challengeId],
      ],
    });

    const verified = await post(app, "/api/auth/verify", loginProof(signer, issued));
    expect(verified.status).toBe(200);
    const body = (await verified.json()) as { token: string; npub: string; tenantId: string };
    expect(body.npub).toBe(signer.npub);
    expect(body.tenantId).toBe("local");
    expect(body.token.length).toBeGreaterThan(0);
    const cookie = verified.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`ns_session=${body.token}`);

    const session = await app.request(`http://${host}/api/auth/session`, { headers: { host, cookie: `ns_session=${body.token}` } });
    expect(session.status).toBe(200);
    const view = (await session.json()) as { authenticated: boolean; npub: string; tenantId: string };
    expect(view.authenticated).toBe(true);
    expect(view.npub).toBe(signer.npub);
    expect(view.tenantId).toBe("local");

    const write = await app.request(`http://${host}/api/publish`, {
      method: "POST",
      headers: { host, origin: `http://${host}`, cookie: `ns_session=${body.token}`, "x-csrf-token": body.token },
    });
    expect(write.status).toBe(200);
  });

  test("a wrong signature is rejected", async () => {
    const { app } = open({ dataDir: tempDir() });
    const signer = createMockSigner();
    const issued = await challengeFor(app, signer.npub);
    const signature = signIssuedChallenge(signer, issued);
    const flipped = `${signature.slice(0, -1)}${signature.endsWith("a") ? "b" : "a"}`;
    const verified = await post(app, "/api/auth/verify", { npub: signer.npub, challengeId: issued.challengeId, signature: flipped });
    expect(verified.status).toBe(401);
    expect(await verified.json()).toEqual({ error: "bad_signature" });
  });

  test("a reused challenge is rejected", async () => {
    const { app } = open({ dataDir: tempDir() });
    const signer = createMockSigner();
    const issued = await challengeFor(app, signer.npub);
    const payload = loginProof(signer, issued);
    const first = await post(app, "/api/auth/verify", payload);
    expect(first.status).toBe(200);
    const second = await post(app, "/api/auth/verify", payload);
    expect(second.status).toBe(401);
    expect(await second.json()).toEqual({ error: "reused" });
  });

  test("an expired challenge is rejected", async () => {
    let now = 1_700_000_000;
    const { app } = open({ dataDir: tempDir(), now: () => unixSeconds(now) });
    const signer = createMockSigner();
    const issued = await challengeFor(app, signer.npub);
    const signature = signIssuedChallenge(signer, issued);
    now += 5 * 60;
    const verified = await post(app, "/api/auth/verify", { npub: signer.npub, challengeId: issued.challengeId, signature });
    expect(verified.status).toBe(401);
    expect(await verified.json()).toEqual({ error: "expired" });
  });

  test("a different npub is rejected", async () => {
    const { app } = open({ dataDir: tempDir() });
    const signer = createMockSigner();
    const other = createMockSigner();
    const issued = await challengeFor(app, signer.npub);
    const verified = await post(app, "/api/auth/verify", {
      npub: other.npub,
      challengeId: issued.challengeId,
      signature: signIssuedChallenge(signer, issued),
    });
    expect(verified.status).toBe(401);
    expect(await verified.json()).toEqual({ error: "npub_mismatch" });
  });

  test("an unknown challenge is rejected", async () => {
    const { app } = open({ dataDir: tempDir() });
    const signer = createMockSigner();
    const issued = await challengeFor(app, signer.npub);
    const verified = await post(app, "/api/auth/verify", {
      npub: signer.npub,
      challengeId: "ab".repeat(16),
      signature: signIssuedChallenge(signer, issued),
    });
    expect(verified.status).toBe(401);
    expect(await verified.json()).toEqual({ error: "unknown_challenge" });
  });

  test("tenancy on keeps one tenant id for the same key", async () => {
    const { app } = open({ dataDir: tempDir(), tenancy: "on" });
    const signer = createMockSigner();
    const other = createMockSigner();
    const firstIssue = await challengeFor(app, signer.npub);
    const first = await post(app, "/api/auth/verify", {
      npub: signer.npub,
      challengeId: firstIssue.challengeId,
      signature: signIssuedChallenge(signer, firstIssue),
    });
    const firstBody = (await first.json()) as { tenantId: string };
    expect(first.status).toBe(200);
    expect(firstBody.tenantId).toMatch(/^k[0-9a-f]{32}$/);

    const secondIssue = await challengeFor(app, signer.npub);
    const second = await post(app, "/api/auth/verify", {
      npub: signer.npub,
      challengeId: secondIssue.challengeId,
      signature: signIssuedChallenge(signer, secondIssue),
    });
    const secondBody = (await second.json()) as { tenantId: string };
    expect(second.status).toBe(200);
    expect(secondBody.tenantId).toBe(firstBody.tenantId);

    const otherIssue = await challengeFor(app, other.npub);
    const otherLogin = await post(app, "/api/auth/verify", {
      npub: other.npub,
      challengeId: otherIssue.challengeId,
      signature: signIssuedChallenge(other, otherIssue),
    });
    const otherBody = (await otherLogin.json()) as { tenantId: string };
    expect(otherLogin.status).toBe(200);
    expect(otherBody.tenantId).not.toBe(firstBody.tenantId);
  });

  test("production does not offer the demo signer", async () => {
    const { app } = open({ dataDir: tempDir(), mode: "production" });
    const response = await post(app, "/api/auth/mock", {});
    expect(response.status).toBe(404);
  });

  test("a signed event body creates a session", async () => {
    const { app } = open({ dataDir: tempDir() });
    const signer = createMockSigner();
    const issued = await challengeFor(app, signer.npub);
    const event = signer.signFixture({
      kind: issued.event.kind,
      created_at: unixSeconds(issued.event.created_at),
      tags: issued.event.tags,
      content: issued.event.content,
    });
    const verified = await post(app, "/api/auth/verify", { npub: signer.npub, challengeId: issued.challengeId, event });
    expect(verified.status).toBe(200);
    expect(((await verified.json()) as { npub: string }).npub).toBe(signer.npub);
  });

  test("a NIP-98 authorization header creates a session once", async () => {
    const { app } = open({ dataDir: tempDir() });
    const signer = createMockSigner();
    const issued = await challengeFor(app, signer.npub);
    const event = signer.signFixture({
      kind: issued.event.kind,
      created_at: unixSeconds(issued.event.created_at),
      tags: issued.event.tags,
      content: issued.event.content,
    });
    const authorization = `Nostr ${Buffer.from(JSON.stringify(event)).toString("base64")}`;
    const verified = await app.request(`http://${host}/api/auth/verify`, {
      method: "POST",
      headers: { host, authorization },
    });
    expect(verified.status).toBe(200);
    const again = await app.request(`http://${host}/api/auth/verify`, {
      method: "POST",
      headers: { host, authorization },
    });
    expect(again.status).toBe(401);
    expect(await again.json()).toEqual({ error: "reused" });
  });

  test("a malformed NIP-98 authorization header is rejected", async () => {
    const { app } = open({ dataDir: tempDir() });
    const verified = await app.request(`http://${host}/api/auth/verify`, {
      method: "POST",
      headers: { host, authorization: "Nostr not-an-event" },
    });
    expect(verified.status).toBe(401);
    expect(await verified.json()).toEqual({ error: "bad_signature" });
  });

  test("a proof for a different URL is rejected", async () => {
    const { app } = open({ dataDir: tempDir() });
    const signer = createMockSigner();
    const issued = await challengeFor(app, signer.npub);
    const verified = await post(app, "/api/auth/verify", loginProof(signer, issued), { "x-forwarded-proto": "https" });
    expect(verified.status).toBe(401);
    expect(await verified.json()).toEqual({ error: "bad_signature" });
  });

  test("a signed event with a different time is rejected", async () => {
    const now = 1_700_000_000;
    const { app } = open({ dataDir: tempDir(), now: () => unixSeconds(now) });
    const signer = createMockSigner();
    const issued = await challengeFor(app, signer.npub);
    const event = signer.signFixture({
      kind: issued.event.kind,
      created_at: unixSeconds(now + 1),
      tags: issued.event.tags,
      content: "",
    });
    const verified = await post(app, "/api/auth/verify", { npub: signer.npub, challengeId: issued.challengeId, event });
    expect(verified.status).toBe(401);
    expect(await verified.json()).toEqual({ error: "bad_signature" });
  });

  test("the demo signer still opens a session", async () => {
    const { app } = open({ dataDir: tempDir(), mode: "demo" });
    const response = await post(app, "/api/auth/mock", {});
    expect(response.status).toBe(200);
    const body = (await response.json()) as { token: string; npub: string };
    expect(body.npub.startsWith("npub1")).toBe(true);
    expect(body.token.length).toBeGreaterThan(0);
  });

  test("a proof whose method is not POST is rejected", async () => {
    const { app } = open({ dataDir: tempDir() });
    const signer = createMockSigner();
    const issued = await challengeFor(app, signer.npub);
    const tags: EventTag[] = [
      ["u", issued.verifyUrl],
      ["method", "GET"],
      ["challenge", issued.challengeId],
    ];
    const event = signer.signFixture({
      kind: issued.event.kind,
      created_at: unixSeconds(issued.event.created_at),
      tags,
      content: "",
    });
    const verified = await post(app, "/api/auth/verify", { npub: signer.npub, challengeId: issued.challengeId, event });
    expect(verified.status).toBe(401);
    expect(await verified.json()).toEqual({ error: "bad_signature" });
  });

  test("https is used when the proxy or the public host says so", async () => {
    const { app } = open({ dataDir: tempDir() });
    const signer = createMockSigner();
    const forwarded = { "x-forwarded-proto": "https" };
    const issued = await challengeFor(app, signer.npub, forwarded);
    expect(issued.verifyUrl).toBe(`https://${host}/api/auth/verify`);
    const verified = await post(app, "/api/auth/verify", loginProof(signer, issued), forwarded);
    expect(verified.status).toBe(200);

    const tls = await app.request(`https://${host}/api/auth/challenge`, {
      method: "POST",
      headers: { host, "content-type": "application/json" },
      body: JSON.stringify({ npub: signer.npub }),
    });
    expect(tls.status).toBe(200);
    expect(readIssuedChallenge(await tls.json()).verifyUrl).toBe(`https://${host}/api/auth/verify`);

    const previous = process.env.NOSTR_SCHEDULER_PUBLIC_HOST;
    process.env.NOSTR_SCHEDULER_PUBLIC_HOST = "sched.example";
    try {
      const { app: publicApp } = open({ dataDir: tempDir() });
      const response = await publicApp.request("http://sched.example/api/auth/challenge", {
        method: "POST",
        headers: { host: "sched.example", "content-type": "application/json" },
        body: JSON.stringify({ npub: signer.npub }),
      });
      expect(response.status).toBe(200);
      expect(readIssuedChallenge(await response.json()).verifyUrl).toBe("https://sched.example/api/auth/verify");
    } finally {
      if (previous === undefined) delete process.env.NOSTR_SCHEDULER_PUBLIC_HOST;
      else process.env.NOSTR_SCHEDULER_PUBLIC_HOST = previous;
    }
  });
});

function writeBunkerProfile(dir: string, npub: string, pubkey: string, bunkerUri: string, relay: string): void {
  writeFileSync(
    join(dir, "profiles.yaml"),
    [
      "profiles:",
      "  - id: desk",
      "    label: Desk",
      `    npub: ${npub}`,
      `    pubkey: ${pubkey}`,
      "    suggester_id: desk-suggester",
      "    signer:",
      "      kind: nip46",
      `      bunker_uri: "${bunkerUri}"`,
      "    relays:",
      `      - ${relay}`,
      "    read_nip65: false",
      "",
    ].join("\n"),
  );
}

describe("bunker login", () => {
  test("a bunker signature creates a session and does not echo the bunker link", async () => {
    const relay = new LocalRelay();
    const url = await relay.start();
    closers.push(() => {
      void relay.stop();
    });
    const bunker = await startMockBunker(url);
    closers.push(() => bunker.close());
    const dir = tempDir();
    const { app } = open({ dataDir: dir, now: () => unixSeconds(1_700_000_000) });
    const npub = npubFromPubkey(bunker.pubkey);
    const issued = await challengeFor(app, npub);
    const verified = await post(app, "/api/auth/verify-bunker", {
      npub,
      challengeId: issued.challengeId,
      bunkerUri: bunker.uri,
    });
    expect(verified.status).toBe(200);
    const body = (await verified.json()) as { token: string; npub: string; tenantId: string };
    expect(body.npub).toBe(npub);
    expect(body.token.length).toBeGreaterThan(0);
    expect(JSON.stringify(body)).not.toContain("bunker://");
    expect(existsSync(join(dir, "profiles.yaml"))).toBe(false);
    expect(bunker.permissions).toEqual(["sign_event:1,sign_event:27235"]);
    const session = await app.request(`http://${host}/api/auth/session`, {
      headers: { host, cookie: `ns_session=${body.token}` },
    });
    const view = (await session.json()) as { authenticated: boolean; npub: string };
    expect(view.authenticated).toBe(true);
    expect(view.npub).toBe(npub);
  });

  test("a paired profile bunker signs in without the client sending the link", async () => {
    const relay = new LocalRelay();
    const url = await relay.start();
    closers.push(() => {
      void relay.stop();
    });
    const bunker = await startMockBunker(url);
    closers.push(() => bunker.close());
    const dir = tempDir();
    const npub = npubFromPubkey(bunker.pubkey);
    writeBunkerProfile(dir, npub, bunker.pubkey, bunker.uri, url);
    const before = readFileSync(join(dir, "profiles.yaml"), "utf8");
    const { app } = open({ dataDir: dir, now: () => unixSeconds(1_700_000_000) });
    const issued = await challengeFor(app, npub);
    const verified = await post(app, "/api/auth/verify-bunker", { npub, challengeId: issued.challengeId });
    expect(verified.status).toBe(200);
    const body = (await verified.json()) as { npub: string };
    expect(body.npub).toBe(npub);
    expect(JSON.stringify(body)).not.toContain("bunker://");
    expect(readFileSync(join(dir, "profiles.yaml"), "utf8")).toBe(before);
  });

  test("a bunker for a different npub is rejected", async () => {
    const relay = new LocalRelay();
    const url = await relay.start();
    closers.push(() => {
      void relay.stop();
    });
    const bunker = await startMockBunker(url);
    closers.push(() => bunker.close());
    const { app } = open({ dataDir: tempDir(), now: () => unixSeconds(1_700_000_000) });
    const other = createMockSigner();
    const issued = await challengeFor(app, other.npub);
    const verified = await post(app, "/api/auth/verify-bunker", {
      npub: other.npub,
      challengeId: issued.challengeId,
      bunkerUri: bunker.uri,
    });
    expect(verified.status).toBe(401);
    expect(await verified.json()).toEqual({ error: "bunker_mismatch" });
  });

  test("a missing challenge is rejected", async () => {
    const { app } = open({ dataDir: tempDir() });
    const signer = createMockSigner();
    const verified = await post(app, "/api/auth/verify-bunker", {
      npub: signer.npub,
      challengeId: "ab".repeat(16),
      bunkerUri: `bunker://${"cd".repeat(32)}?relay=${encodeURIComponent("ws://127.0.0.1:1")}&secret=nope`,
    });
    expect(verified.status).toBe(401);
    expect(await verified.json()).toEqual({ error: "unknown_challenge" });
  });

  test("sign-in without a bunker link or a paired profile is rejected", async () => {
    const { app } = open({ dataDir: tempDir() });
    const signer = createMockSigner();
    const issued = await challengeFor(app, signer.npub);
    const verified = await post(app, "/api/auth/verify-bunker", { npub: signer.npub, challengeId: issued.challengeId });
    expect(verified.status).toBe(400);
    expect(await verified.json()).toEqual({ error: "bunker_required" });
  });
});

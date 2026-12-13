import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { unixSeconds } from "../src/domain/brand.ts";
import type { TeamView } from "../src/domain/team.ts";
import { tenantId } from "../src/domain/tenant.ts";
import { createApp } from "../src/http/app.ts";
import { createMockSigner } from "../src/mock-signer/index.ts";
import { loadProfiles } from "../src/profiles/load.ts";
import { TeamStore } from "../src/team/store.ts";
import { resolveDataDir } from "../src/tenancy/data-dir.ts";
import { readIssuedChallenge, signIssuedChallenge } from "./auth-http.ts";

const host = "127.0.0.1:4173";
const now = 1_700_000_000;
const mode = { NOSTR_SCHEDULER_MODE: "test" };
const requireTokenBefore = process.env.NOSTR_SCHEDULER_MCP_REQUIRE_TOKEN;
const dirs: string[] = [];
const closers: Array<() => void> = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sched-mcp-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  if (requireTokenBefore === undefined) delete process.env.NOSTR_SCHEDULER_MCP_REQUIRE_TOKEN;
  else process.env.NOSTR_SCHEDULER_MCP_REQUIRE_TOKEN = requireTokenBefore;
  for (const close of closers.splice(0)) close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function open(options: Parameters<typeof createApp>[0]) {
  const app = createApp({ now: () => unixSeconds(now), ...options });
  closers.push(app.close);
  return app;
}

function writeProfile(dir: string, id: string): void {
  const signer = createMockSigner(mode);
  writeFileSync(
    join(dir, "profiles.yaml"),
    [
      "profiles:",
      `  - id: ${id}`,
      `    label: ${id}`,
      `    npub: ${signer.npub}`,
      `    pubkey: ${signer.pubkey}`,
      `    suggester_id: ${id}-suggester`,
      "    signer:",
      "      kind: mock",
      "    relays:",
      "      - ws://127.0.0.1:9",
      "    read_nip65: false",
      "",
    ].join("\n"),
  );
}

function requireToken(): void {
  process.env.NOSTR_SCHEDULER_MCP_REQUIRE_TOKEN = "1";
}

async function post(app: ReturnType<typeof createApp>["app"], path: string, payload: unknown, token?: string) {
  const headers: Record<string, string> = { host, "content-type": "application/json" };
  if (token) {
    headers.origin = `http://${host}`;
    headers.cookie = `ns_session=${token}`;
    headers["x-csrf-token"] = token;
  }
  return app.request(`http://${host}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
}

async function login(app: ReturnType<typeof createApp>["app"], signer = createMockSigner(mode)) {
  const challenged = await post(app, "/api/auth/challenge", { npub: signer.npub });
  expect(challenged.status).toBe(200);
  const issued = readIssuedChallenge(await challenged.json());
  const verified = await post(app, "/api/auth/verify", {
    npub: signer.npub,
    challengeId: issued.challengeId,
    signature: signIssuedChallenge(signer, issued),
  });
  expect(verified.status).toBe(200);
  return (await verified.json()) as { token: string; tenantId: string };
}

async function mint(app: ReturnType<typeof createApp>["app"], session: string, label: string) {
  const response = await post(app, "/api/bots", { label }, session);
  expect(response.status).toBe(200);
  return (await response.json()) as { id: string; label: string; token: string };
}

async function mcp(
  app: ReturnType<typeof createApp>["app"],
  token: string | undefined,
  name: string,
  args: Record<string, unknown>,
  extra: Record<string, string> = {},
) {
  const headers: Record<string, string> = { host, "content-type": "application/json", ...extra };
  if (token) headers.authorization = `Bearer ${token}`;
  return app.request(`http://${host}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
}

async function teamFrom(response: Response, profileId: string): Promise<TeamView> {
  expect(response.status).toBe(200);
  const body = (await response.json()) as { result: { content: { text: string }[] } };
  const view = JSON.parse(body.result.content[0]?.text ?? "") as TeamView;
  expect(view.profileId).toBe(profileId);
  return view;
}

describe("bot bearer tokens", () => {
  test("mint and get_team succeed with a bearer token", async () => {
    requireToken();
    const dir = tempDir();
    writeProfile(dir, "example");
    const { app } = open({ dataDir: dir });
    const session = await login(app);
    expect(session.tenantId).toBe("local");
    const minted = await mint(app, session.token, "grok");
    expect(minted.token.startsWith("nsb_")).toBe(true);
    expect(minted.id.startsWith("bot_")).toBe(true);

    const listed = await app.request(`http://${host}/api/bots`, {
      headers: { host, cookie: `ns_session=${session.token}` },
    });
    expect(listed.status).toBe(200);
    const bots = (await listed.json()) as { bots: { id: string; label: string; scopes: string; createdAt: number; revokedAt: number | null }[] };
    expect(bots.bots).toEqual([{ id: minted.id, label: "grok", scopes: "mcp", createdAt: now, revokedAt: null }]);
    expect(JSON.stringify(bots)).not.toContain(minted.token);
    expect(readFileSync(join(dir, "accounts.sqlite")).includes(minted.token)).toBe(false);

    const called = await mcp(app, minted.token, "get_team", { profileId: "example" });
    const view = await teamFrom(called, "example");
    expect(view.connect).toContain(dir);
  });

  test("a missing bearer token is rejected when a token is required", async () => {
    requireToken();
    const dir = tempDir();
    writeProfile(dir, "example");
    const { app } = open({ dataDir: dir });
    const response = await mcp(app, undefined, "get_team", { profileId: "example" });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
  });

  test("a wrong bearer token is rejected", async () => {
    requireToken();
    const dir = tempDir();
    writeProfile(dir, "example");
    const { app } = open({ dataDir: dir });
    const session = await login(app);
    const minted = await mint(app, session.token, "grok");
    const last = minted.token.slice(-1);
    const wrong = `${minted.token.slice(0, -1)}${last === "a" ? "b" : "a"}`;
    const response = await mcp(app, wrong, "get_team", { profileId: "example" });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
  });

  test("a revoked bearer token is rejected", async () => {
    requireToken();
    const dir = tempDir();
    writeProfile(dir, "example");
    const { app } = open({ dataDir: dir });
    const session = await login(app);
    const minted = await mint(app, session.token, "grok");
    const revoked = await post(app, `/api/bots/${minted.id}/revoke`, {}, session.token);
    expect(revoked.status).toBe(200);
    expect(await revoked.json()).toMatchObject({ id: minted.id, label: "grok", revokedAt: now });
    const response = await mcp(app, minted.token, "get_team", { profileId: "example" });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
  });

  test("a session cookie without a bearer token is rejected when a token is required", async () => {
    requireToken();
    const dir = tempDir();
    writeProfile(dir, "example");
    const { app } = open({ dataDir: dir });
    const session = await login(app);
    const bots = await app.request(`http://${host}/api/bots`, {
      headers: { host, cookie: `ns_session=${session.token}` },
    });
    expect(bots.status).toBe(200);
    const response = await mcp(app, undefined, "get_team", { profileId: "example" }, {
      cookie: `ns_session=${session.token}`,
      "x-csrf-token": session.token,
      origin: `http://${host}`,
    });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
  });

  test("a public host accepts a bearer token and still requires one", async () => {
    const previousHost = process.env.NOSTR_SCHEDULER_PUBLIC_HOST;
    const previousConnect = process.env.NOSTR_SCHEDULER_MCP_CONNECT;
    process.env.NOSTR_SCHEDULER_PUBLIC_HOST = "scheduler.example.com";
    delete process.env.NOSTR_SCHEDULER_MCP_CONNECT;
    try {
      const root = tempDir();
      const { app } = open({ dataDir: root, tenancy: "on" });
      const session = await login(app);
      const dir = resolveDataDir({ tenancy: "on", root, tenantId: tenantId(session.tenantId) });
      writeProfile(dir, "example");
      const minted = await mint(app, session.token, "grok");
      const view = await teamFrom(
        await mcp(app, minted.token, "get_team", { profileId: "example" }, { host: "scheduler.example.com" }),
        "example",
      );
      expect(view.connect).toBe("https://scheduler.example.com/mcp");
      const missing = await app.request("https://scheduler.example.com/mcp", {
        method: "POST",
        headers: { host: "scheduler.example.com", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
      });
      expect(missing.status).toBe(401);
      const foreign = await mcp(app, minted.token, "get_team", { profileId: "example" }, { host: "evil.example" });
      expect(foreign.status).toBe(403);
    } finally {
      if (previousHost === undefined) delete process.env.NOSTR_SCHEDULER_PUBLIC_HOST;
      else process.env.NOSTR_SCHEDULER_PUBLIC_HOST = previousHost;
      if (previousConnect === undefined) delete process.env.NOSTR_SCHEDULER_MCP_CONNECT;
      else process.env.NOSTR_SCHEDULER_MCP_CONNECT = previousConnect;
    }
  });

  test("loopback MCP stays open when tenancy is off and a token is not required", async () => {
    const dir = tempDir();
    writeProfile(dir, "example");
    const { app } = open({ dataDir: dir });
    const response = await mcp(app, undefined, "get_team", { profileId: "example" });
    await teamFrom(response, "example");
  });

  test("a token reads its tenant directory and not the other tenant", async () => {
    const root = tempDir();
    const { app } = open({ dataDir: root, tenancy: "on" });
    const first = await login(app);
    const second = await login(app, createMockSigner(mode));
    expect(first.tenantId).not.toBe(second.tenantId);
    const dirA = resolveDataDir({ tenancy: "on", root, tenantId: tenantId(first.tenantId) });
    const dirB = resolveDataDir({ tenancy: "on", root, tenantId: tenantId(second.tenantId) });
    expect(dirA).not.toBe(dirB);
    writeProfile(dirA, "alpha");
    writeProfile(dirB, "beta");
    const tokenA = await mint(app, first.token, "alpha bot");
    const tokenB = await mint(app, second.token, "beta bot");

    const missing = await mcp(app, undefined, "get_team", { profileId: "alpha" });
    expect(missing.status).toBe(401);

    const alpha = await teamFrom(await mcp(app, tokenA.token, "get_team", { profileId: "alpha" }), "alpha");
    expect(alpha.connect).toContain(join("tenants", first.tenantId));
    expect(alpha.connect).not.toContain(join("tenants", second.tenantId));
    const reported = await mcp(app, tokenA.token, "report_status", {
      profileId: "alpha",
      suggesterId: "alpha-suggester",
      role: "scout",
      state: "working",
      line: "alpha only",
    });
    expect(reported.status).toBe(200);
    const again = await teamFrom(await mcp(app, tokenA.token, "get_team", { profileId: "alpha" }), "alpha");
    expect(again.cards.find((card) => card.role.id === "scout")?.log.map((entry) => entry.line)).toContain("alpha only");

    const beta = await teamFrom(await mcp(app, tokenB.token, "get_team", { profileId: "beta" }), "beta");
    expect(beta.connect).toContain(join("tenants", second.tenantId));
    expect(beta.connect).not.toContain(join("tenants", first.tenantId));
    expect(JSON.stringify(beta)).not.toContain("alpha only");
    const other = new TeamStore(dirB);
    try {
      const profile = loadProfiles(join(dirB, "profiles.yaml"), mode)[0];
      if (!profile) throw new Error("missing profile");
      const stored = other.view(profile, unixSeconds(now));
      expect(stored.cards.every((card) => card.log.length === 0)).toBe(true);
    } finally {
      other.close();
    }

    const foreign = await mcp(app, tokenA.token, "get_team", { profileId: "beta" });
    expect(foreign.status).toBe(200);
    const foreignBody = (await foreign.json()) as { error?: { message: string } };
    expect(foreignBody.error?.message).toMatch(/no profile beta/);
  });

  test("a token minted in one data directory is rejected by another", async () => {
    requireToken();
    const leftDir = tempDir();
    const rightDir = tempDir();
    writeProfile(leftDir, "example");
    writeProfile(rightDir, "example");
    const left = open({ dataDir: leftDir });
    const right = open({ dataDir: rightDir });
    const session = await login(left.app);
    const minted = await mint(left.app, session.token, "left");
    const denied = await mcp(right.app, minted.token, "get_team", { profileId: "example" });
    expect(denied.status).toBe(401);
    await teamFrom(await mcp(left.app, minted.token, "get_team", { profileId: "example" }), "example");
  });
});

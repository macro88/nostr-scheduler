import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createApp } from "../src/http/app.ts";
import { createMockSigner } from "../src/mock-signer/index.ts";
import { readIssuedChallenge, signIssuedChallenge } from "./auth-http.ts";

const host = "127.0.0.1:4173";
const example = readFileSync(new URL("../examples/criteria/example-profile.md", import.meta.url), "utf8");
const dirs: string[] = [];
const closers: Array<() => void> = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sched-links-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function open(options: Parameters<typeof createApp>[0]) {
  const app = createApp(options);
  closers.push(app.close);
  return app;
}

function criteria(dir: string, id: string) {
  writeFileSync(join(dir, `${id}.md`), example.replace("profile_id: example", `profile_id: ${id}`));
}

function profileBody(signer: ReturnType<typeof createMockSigner>, label: string) {
  const id = label.toLowerCase();
  return {
    label,
    npub: signer.npub,
    signer: { kind: "nip07" },
    criteriaPath: `${id}.md`,
    relays: ["ws://127.0.0.1:9"],
  };
}

async function post(app: ReturnType<typeof createApp>["app"], path: string, payload: unknown, headers?: Record<string, string>) {
  return app.request(`http://${host}${path}`, {
    method: "POST",
    headers: { host, "content-type": "application/json", ...headers },
    body: JSON.stringify(payload),
  });
}

async function login(app: ReturnType<typeof createApp>["app"], signer: ReturnType<typeof createMockSigner>) {
  const issued = await post(app, "/api/auth/challenge", { npub: signer.npub });
  expect(issued.status).toBe(200);
  const challenge = readIssuedChallenge(await issued.json());
  const verified = await post(app, "/api/auth/verify", {
    npub: signer.npub,
    challengeId: challenge.challengeId,
    signature: signIssuedChallenge(signer, challenge),
  });
  expect(verified.status).toBe(200);
  const body = (await verified.json()) as { token: string; npub: string; tenantId: string };
  const cookie = verified.headers.get("set-cookie")?.split(";")[0] ?? "";
  return {
    token: body.token,
    npub: body.npub,
    tenantId: body.tenantId,
    headers: {
      host,
      origin: `http://${host}`,
      cookie,
      "x-csrf-token": body.token,
      "content-type": "application/json",
    },
  };
}

type LinkList = {
  enforced: boolean;
  links: { npub: string; pubkey: string; linkedAt: number; master: boolean }[];
};

async function linksOf(app: ReturnType<typeof createApp>["app"], headers: Record<string, string>) {
  const response = await app.request(`http://${host}/api/profiles/links`, { headers });
  expect(response.status).toBe(200);
  return (await response.json()) as LinkList;
}

async function linkNpub(
  app: ReturnType<typeof createApp>["app"],
  headers: Record<string, string>,
  signer: ReturnType<typeof createMockSigner>,
) {
  const issued = await post(app, "/api/profiles/links/challenge", { npub: signer.npub }, headers);
  expect(issued.status).toBe(200);
  const challenge = readIssuedChallenge(await issued.json());
  expect(challenge.verifyUrl).toBe(`http://${host}/api/profiles/links`);
  expect(challenge.method).toBe("POST");
  expect(challenge.event.content).toBe("");
  expect(challenge.event.tags[0]).toEqual(["u", challenge.verifyUrl]);
  expect(challenge.event.tags[1]).toEqual(["method", "POST"]);
  return post(
    app,
    "/api/profiles/links",
    { npub: signer.npub, challengeId: challenge.challengeId, signature: signIssuedChallenge(signer, challenge) },
    headers,
  );
}

describe("profile links", () => {
  test("a signed proof links an npub, a bad signature does not, and unlink removes it", async () => {
    const dir = tempDir();
    criteria(dir, "desk");
    criteria(dir, "alt");
    const { app } = open({ dataDir: dir, tenancy: "on" });
    const master = createMockSigner();
    const alt = createMockSigner();
    const stranger = createMockSigner();
    const session = await login(app, master);

    const listed = await linksOf(app, session.headers);
    expect(listed.enforced).toBe(true);
    expect(listed.links.map((link) => link.npub)).toEqual([master.npub]);
    expect(listed.links[0]?.master).toBe(true);

    const ownProfile = await post(app, "/api/profiles", profileBody(master, "Desk"), session.headers);
    expect(ownProfile.status).toBe(201);
    const blocked = await post(app, "/api/profiles", profileBody(alt, "Alt"), session.headers);
    expect(blocked.status).toBe(400);
    expect(JSON.stringify(await blocked.json())).toContain("Link this npub");

    const issued = await post(app, "/api/profiles/links/challenge", { npub: stranger.npub }, session.headers);
    const challenge = readIssuedChallenge(await issued.json());
    const signature = signIssuedChallenge(stranger, challenge);
    const flipped = `${signature.slice(0, -1)}${signature.endsWith("a") ? "b" : "a"}`;
    const rejected = await post(
      app,
      "/api/profiles/links",
      { npub: stranger.npub, challengeId: challenge.challengeId, signature: flipped },
      session.headers,
    );
    expect(rejected.status).toBe(401);
    expect(await rejected.json()).toEqual({ error: "bad_signature" });
    expect((await linksOf(app, session.headers)).links.map((link) => link.npub)).toEqual([master.npub]);

    const linked = await linkNpub(app, session.headers, alt);
    expect(linked.status).toBe(200);
    const again = await linkNpub(app, session.headers, alt);
    expect(again.status).toBe(200);
    const after = await linksOf(app, session.headers);
    expect(after.links.map((link) => link.npub)).toEqual([master.npub, alt.npub]);
    expect(after.links[1]?.master).toBe(false);

    const altProfile = await post(app, "/api/profiles", profileBody(alt, "Alt"), session.headers);
    expect(altProfile.status).toBe(201);
    const visible = await app.request(`http://${host}/api/profiles`, { headers: session.headers });
    const names = ((await visible.json()) as { id: string }[]).map((item) => item.id);
    expect(names).toEqual(["desk", "alt"]);

    const removed = await app.request(`http://${host}/api/profiles/links/${encodeURIComponent(alt.npub)}`, {
      method: "DELETE",
      headers: session.headers,
    });
    expect(removed.status).toBe(200);
    expect((await linksOf(app, session.headers)).links.map((link) => link.npub)).toEqual([master.npub]);
    const hidden = await app.request(`http://${host}/api/profiles`, { headers: session.headers });
    expect(((await hidden.json()) as { id: string }[]).map((item) => item.id)).toEqual(["desk"]);
    const stored = await app.request(`http://${host}/api/profiles`, { headers: { host } });
    expect(((await stored.json()) as { id: string }[]).map((item) => item.id)).toEqual(["desk", "alt"]);

    const masterUnlink = await app.request(`http://${host}/api/profiles/links/${encodeURIComponent(master.npub)}`, {
      method: "DELETE",
      headers: session.headers,
    });
    expect(masterUnlink.status).toBe(409);
    expect(await masterUnlink.json()).toEqual({ error: "master_identity" });
    expect((await linksOf(app, session.headers)).links.map((link) => link.npub)).toEqual([master.npub]);
  });

  test("an npub linked to one account cannot be linked to another", async () => {
    const { app } = open({ dataDir: tempDir(), tenancy: "on" });
    const first = createMockSigner();
    const second = createMockSigner();
    const alt = createMockSigner();
    const firstSession = await login(app, first);
    const secondSession = await login(app, second);
    expect((await linkNpub(app, firstSession.headers, alt)).status).toBe(200);
    const stolen = await linkNpub(app, secondSession.headers, alt);
    expect(stolen.status).toBe(409);
    expect(await stolen.json()).toEqual({ error: "already_linked" });
    expect((await linksOf(app, firstSession.headers)).links.map((link) => link.npub)).toContain(alt.npub);
    expect((await linksOf(app, secondSession.headers)).links.map((link) => link.npub)).not.toContain(alt.npub);
    expect(firstSession.tenantId).not.toBe(secondSession.tenantId);
  });

  test("a login signature does not link an npub", async () => {
    const { app } = open({ dataDir: tempDir(), tenancy: "on" });
    const master = createMockSigner();
    const alt = createMockSigner();
    const session = await login(app, master);
    const issued = await post(app, "/api/auth/challenge", { npub: alt.npub });
    const challenge = readIssuedChallenge(await issued.json());
    const rejected = await post(
      app,
      "/api/profiles/links",
      { npub: alt.npub, challengeId: challenge.challengeId, signature: signIssuedChallenge(alt, challenge) },
      session.headers,
    );
    expect(rejected.status).toBe(401);
    expect(await rejected.json()).toEqual({ error: "unknown_challenge" });
    expect((await linksOf(app, session.headers)).links.map((link) => link.npub)).toEqual([master.npub]);
  });

  test("tenancy off still saves and lists a profile that was never linked", async () => {
    const dir = tempDir();
    criteria(dir, "desk");
    const { app } = open({ dataDir: dir, tenancy: "off" });
    const signer = createMockSigner();
    const opened = await app.request(`http://${host}/api/session`, { headers: { host } });
    const token = ((await opened.json()) as { token: string }).token;
    const cookie = opened.headers.get("set-cookie")?.split(";")[0] ?? "";
    const headers = {
      host,
      origin: `http://${host}`,
      cookie,
      "x-csrf-token": token,
      "content-type": "application/json",
    };
    const created = await post(app, "/api/profiles", profileBody(signer, "Desk"), headers);
    expect(created.status).toBe(201);
    const listed = await app.request(`http://${host}/api/profiles`, { headers: { host } });
    expect(((await listed.json()) as { id: string; npub: string }[]).map((item) => item.npub)).toEqual([signer.npub]);

    const session = await login(app, createMockSigner());
    const links = await linksOf(app, session.headers);
    expect(links.enforced).toBe(false);
    const still = await app.request(`http://${host}/api/profiles`, { headers: session.headers });
    expect(((await still.json()) as { npub: string }[]).map((item) => item.npub)).toContain(signer.npub);
  });
});

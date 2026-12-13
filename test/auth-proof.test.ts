import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { LOGIN_KIND } from "../src/auth/challenge.ts";
import { unixSeconds } from "../src/domain/brand.ts";
import type { EventTag } from "../src/domain/types.ts";
import { createApp } from "../src/http/app.ts";
import { createMockSigner } from "../src/mock-signer/index.ts";
import { loginProofRequest, signedAuthEvent, type EventSigner } from "../web/src/auth-proof.ts";

const host = "127.0.0.1:4173";
const dirs: string[] = [];
const closers: Array<() => void> = [];
const extensionMessage = "A browser extension has to sign this challenge. Nostr Connect can sign in on the login screen.";

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sched-auth-proof-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function open() {
  const app = createApp({ dataDir: tempDir() });
  closers.push(app.close);
  return app.app;
}

async function post(app: ReturnType<typeof createApp>["app"], path: string, payload: unknown, headers?: Record<string, string>) {
  return app.request(`http://${host}${path}`, {
    method: "POST",
    headers: { host, "content-type": "application/json", ...headers },
    body: JSON.stringify(payload),
  });
}

function extensionSigner(signer: ReturnType<typeof createMockSigner>, seen?: { event: unknown }): EventSigner {
  return {
    async signEvent(event: unknown) {
      if (seen) seen.event = event;
      if (typeof event !== "object" || event === null) throw new Error("expected an event");
      const unsigned = event as { kind: number; created_at: number; tags: readonly EventTag[]; content: string };
      return signer.signFixture({
        kind: unsigned.kind,
        created_at: unixSeconds(unsigned.created_at),
        tags: unsigned.tags,
        content: unsigned.content,
      });
    },
  };
}

function refuseToSign(): EventSigner {
  return {
    signEvent() {
      return Promise.reject(new Error("signEvent was called"));
    },
  };
}

describe("browser auth proof", () => {
  test("an extension sign-in posts the issued event and opens a session", async () => {
    const app = open();
    const signer = createMockSigner();
    const issued = await post(app, "/api/auth/challenge", { npub: signer.npub });
    expect(issued.status).toBe(200);
    const seen = { event: undefined as unknown };
    const proof = await loginProofRequest({
      challenge: await issued.json(),
      bunkerUri: "",
      signer: extensionSigner(signer, seen),
    });
    expect(proof.path).toBe("/api/auth/verify");
    if (proof.path !== "/api/auth/verify") return;
    expect(proof.body.event.kind).toBe(LOGIN_KIND);
    expect(proof.body.event.content).toBe("");
    expect(proof.body.event.tags.map((tag) => tag[0])).toEqual(["u", "method", "challenge"]);
    expect(seen.event).toMatchObject({ kind: LOGIN_KIND, content: "" });
    expect("signature" in proof.body).toBe(false);

    const verified = await post(app, proof.path, { npub: signer.npub, ...proof.body });
    expect(verified.status).toBe(200);
    const body = (await verified.json()) as { token: string; npub: string };
    expect(body.npub).toBe(signer.npub);
    expect(body.token.length).toBeGreaterThan(0);
  });

  test("a link proof posts the issued event", async () => {
    const app = open();
    const master = createMockSigner();
    const alt = createMockSigner();
    const challenge = await post(app, "/api/auth/challenge", { npub: master.npub });
    const login = await loginProofRequest({
      challenge: await challenge.json(),
      bunkerUri: "",
      signer: extensionSigner(master),
    });
    const session = await post(app, login.path, { npub: master.npub, ...login.body });
    expect(session.status).toBe(200);
    const token = ((await session.json()) as { token: string }).token;
    const cookie = session.headers.get("set-cookie")?.split(";")[0] ?? "";
    const headers = { origin: `http://${host}`, cookie, "x-csrf-token": token };
    const linkChallenge = await post(app, "/api/profiles/links/challenge", { npub: alt.npub }, headers);
    expect(linkChallenge.status).toBe(200);
    const proof = await signedAuthEvent(await linkChallenge.json(), extensionSigner(alt));
    expect(proof.event.content).toBe("");
    expect(proof.event.tags[0]).toEqual(["u", `http://${host}/api/profiles/links`]);
    const linked = await post(app, "/api/profiles/links", { npub: alt.npub, challengeId: proof.challengeId, event: proof.event }, headers);
    expect(linked.status).toBe(200);
    const row = (await linked.json()) as { npub: string; master: boolean };
    expect(row.npub).toBe(alt.npub);
    expect(row.master).toBe(false);
  });

  test("a challenge message string is not signed", async () => {
    const challengeId = "cd".repeat(16);
    const pubkey = "ab".repeat(32);
    const tags = [
      ["u", "http://127.0.0.1/api/auth/verify"],
      ["method", "POST"],
      ["challenge", challengeId],
    ];
    const message = JSON.stringify([0, pubkey, 1_700_000_000, LOGIN_KIND, tags, "Sign this challenge"]);
    await expect(signedAuthEvent({ challengeId, message }, refuseToSign())).rejects.toThrow("This challenge is unreadable.");
  });

  test("prose challenge content is not signed", async () => {
    const challengeId = "cd".repeat(16);
    const verifyUrl = "http://127.0.0.1/api/auth/verify";
    await expect(
      signedAuthEvent(
        {
          challengeId,
          verifyUrl,
          method: "POST",
          event: {
            kind: LOGIN_KIND,
            pubkey: "ab".repeat(32),
            created_at: 1_700_000_000,
            content: "Sign this challenge",
            tags: [
              ["u", verifyUrl],
              ["method", "POST"],
              ["challenge", challengeId],
            ],
          },
        },
        refuseToSign(),
      ),
    ).rejects.toThrow("This challenge is unreadable.");
  });

  test("a bunker link is sent to verify-bunker without an extension signature", async () => {
    const challengeId = "ef".repeat(16);
    const bunkerUri = "bunker://example";
    const proof = await loginProofRequest({
      challenge: { challengeId },
      bunkerUri,
      signer: refuseToSign(),
    });
    expect(proof).toEqual({
      path: "/api/auth/verify-bunker",
      body: { challengeId, bunkerUri },
    });
  });

  test("signing without an extension points at the login bunker", async () => {
    await expect(signedAuthEvent({ challengeId: "ab" }, null)).rejects.toThrow(extensionMessage);
    await expect(loginProofRequest({ challenge: { challengeId: "ab" }, bunkerUri: "", signer: null })).rejects.toThrow(extensionMessage);
  });
});

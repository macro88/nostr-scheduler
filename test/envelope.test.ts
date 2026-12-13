import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { EnvelopeError, openFileText, sealFileText } from "../src/crypto/envelope.ts";
import { createMockSigner } from "../src/mock-signer/index.ts";
import { writeProfileDocument } from "../src/profiles/file.ts";
import { loadProfiles } from "../src/profiles/load.ts";
import { setProfileSigner } from "../src/profiles/save.ts";
import { memorySessionStore } from "../src/signers/session-store.ts";
import { createSession, loadOrCreateSession, writeLegacySessionFile } from "../src/signers/nip46-session.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "sched-envelope-"));
}

function kekEnv(): NodeJS.ProcessEnv {
  return { NOSTR_SCHEDULER_MODE: "test", NOSTR_SCHEDULER_KEK: randomBytes(32).toString("base64url") };
}

function expectCode(run: () => void, code: EnvelopeError["code"]): void {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(EnvelopeError);
  expect(caught).toMatchObject({ code });
}

function profileDoc(signer: ReturnType<typeof createMockSigner>, bunkerUri?: string): Record<string, unknown> {
  return {
    profiles: [
      {
        id: "desk",
        label: "Desk",
        npub: signer.npub,
        pubkey: signer.pubkey,
        suggester_id: "desk-suggester",
        signer: bunkerUri ? { kind: "nip46", bunker_uri: bunkerUri } : { kind: "mock" },
        relays: ["ws://127.0.0.1:9"],
        read_nip65: false,
      },
    ],
  };
}

describe("envelope encryption", () => {
  test("round-trips text and keeps plaintext off disk", () => {
    const dir = tempDir();
    const env = kekEnv();
    const first = sealFileText("alpha", dir, env);
    const second = sealFileText("beta", dir, env);
    expect(first.startsWith("nsenc1.")).toBe(true);
    expect(second.startsWith("nsenc1.")).toBe(true);
    expect(first).not.toBe(second);
    expect(openFileText(first, dir, env)).toBe("alpha");
    expect(openFileText(second, dir, env)).toBe("beta");
    const keyPath = join(dir, ".tenant-key");
    expect(readFileSync(keyPath, "utf8").startsWith("nskey1.")).toBe(true);
    expect(statSync(keyPath).mode & 0o777).toBe(0o600);
  });

  test("accepts the same platform key as hex or base64", () => {
    const raw = randomBytes(32);
    const dir = tempDir();
    const sealed = sealFileText("same", dir, { NOSTR_SCHEDULER_KEK: raw.toString("base64") });
    expect(openFileText(sealed, dir, { NOSTR_SCHEDULER_KEK: raw.toString("hex") })).toBe("same");
    expect(openFileText(sealed, dir, { NOSTR_SCHEDULER_KEK: raw.toString("base64url") })).toBe("same");
  });

  test("rejects a platform key that is not 32 bytes", () => {
    const dir = tempDir();
    expectCode(() => sealFileText("x", dir, { NOSTR_SCHEDULER_KEK: "nope" }), "bad-kek");
    expect(existsSync(join(dir, ".tenant-key"))).toBe(false);
    expectCode(() => openFileText("plain", dir, { NOSTR_SCHEDULER_KEK: "nope" }), "bad-kek");
  });

  test("fails when the platform key does not match", () => {
    const dir = tempDir();
    const env = kekEnv();
    const sealed = sealFileText("bunker://hidden", dir, env);
    expect(sealed).not.toContain("bunker://");
    expectCode(() => openFileText(sealed, dir, kekEnv()), "decrypt-failed");
    expect(openFileText(sealed, dir, env)).toBe("bunker://hidden");
    expectCode(() => openFileText(sealed, dir, {}), "kek-missing");
    rmSync(join(dir, ".tenant-key"));
    expectCode(() => openFileText(sealed, dir, env), "decrypt-failed");
  });

  test("reads plaintext when a platform key is set and writes plaintext when it is unset", () => {
    const dir = tempDir();
    const text = "bunker://still-here";
    expect(openFileText(text, dir, kekEnv())).toBe(text);
    expect(existsSync(join(dir, ".tenant-key"))).toBe(false);
    expect(sealFileText(text, dir, { NOSTR_SCHEDULER_KEK: "  " })).toBe(text);
    expect(existsSync(join(dir, ".tenant-key"))).toBe(false);
  });

  test("uses a different data key in each directory", () => {
    const env = kekEnv();
    const left = tempDir();
    const right = tempDir();
    const sealed = sealFileText("shared-text", left, env);
    sealFileText("shared-text", right, env);
    expect(openFileText(sealed, left, env)).toBe("shared-text");
    expectCode(() => openFileText(sealed, right, env), "decrypt-failed");
  });

  test("saves profiles.yaml without a raw bunker link", () => {
    const dir = tempDir();
    const plain = { NOSTR_SCHEDULER_MODE: "test" };
    const env = kekEnv();
    const signer = createMockSigner(plain);
    const bunker = `bunker://${"ab".repeat(32)}?relay=${encodeURIComponent("wss://relay.example")}&secret=pairing-secret-value`;
    const path = join(dir, "profiles.yaml");
    writeFileSync(
      path,
      [
        "profiles:",
        "  - id: desk",
        "    label: Desk",
        `    npub: ${signer.npub}`,
        `    pubkey: ${signer.pubkey}`,
        "    suggester_id: desk-suggester",
        "    signer:",
        "      kind: nip46",
        `      bunker_uri: "${bunker}"`,
        "    relays:",
        "      - ws://127.0.0.1:9",
        "    read_nip65: false",
        "",
      ].join("\n"),
    );
    expect(loadProfiles(path, env)[0]?.signer).toEqual({ kind: "nip46", bunkerUri: bunker });
    expect(readFileSync(path, "utf8")).toContain("bunker://");

    writeProfileDocument(path, profileDoc(signer), plain);
    setProfileSigner(path, "desk", { kind: "nip46", bunker_uri: bunker }, env);
    const disk = readFileSync(path, "utf8");
    expect(disk.startsWith("nsenc1.")).toBe(true);
    expect(disk).not.toContain("bunker://");
    expect(disk).not.toContain("pairing-secret-value");
    expect(loadProfiles(path, env)[0]?.signer).toEqual({ kind: "nip46", bunkerUri: bunker });

    const next = `bunker://${"cd".repeat(32)}?relay=${encodeURIComponent("wss://relay.example")}&secret=other-secret`;
    setProfileSigner(path, "desk", { kind: "nip46", bunker_uri: next }, env);
    const again = readFileSync(path, "utf8");
    expect(again.startsWith("nsenc1.")).toBe(true);
    expect(again).not.toContain("bunker://");
    expect(loadProfiles(path, env)[0]?.signer).toEqual({ kind: "nip46", bunkerUri: next });
  });

  test("encrypts the bunker session file in the tenant directory", () => {
    const root = tempDir();
    const nip = join(root, "nip46");
    const env = kekEnv();
    const signer = createMockSigner(env);
    writeProfileDocument(join(root, "profiles.yaml"), profileDoc(signer), env);
    const keyBefore = readFileSync(join(root, ".tenant-key"), "utf8");

    const created = createSession();
    const path = writeLegacySessionFile(nip, created, env);
    const disk = readFileSync(path, "utf8");
    expect(disk.startsWith("nsenc1.")).toBe(true);
    expect(disk.includes("{")).toBe(false);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(existsSync(join(nip, ".tenant-key"))).toBe(false);
    expect(readFileSync(join(root, ".tenant-key"), "utf8")).toBe(keyBefore);

    const loaded = loadOrCreateSession(nip, {
      keychain: () => null,
      allowFile: true,
      env,
      warn: () => undefined,
    });
    expect(loaded.pubkey).toBe(created.pubkey);

    const store = memorySessionStore();
    const migrated = loadOrCreateSession(nip, { store, keychain: () => null, env });
    expect(migrated.pubkey).toBe(created.pubkey);
    expect(existsSync(path)).toBe(false);
    expect(store.read()).not.toBe(null);
  });
});

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Payload files start with nsenc1. The tenant key file starts with nskey1.
// The rest is base64url(12-byte iv || ciphertext || 16-byte tag), AES-256-GCM.
// The prefix, including the dot, is additional authenticated data.
// A payload that does not start with nsenc1. is plaintext.

const PAYLOAD_PREFIX = "nsenc1.";
const KEY_PREFIX = "nskey1.";
const KEY_FILE = ".tenant-key";
const IV_BYTES = 12;
const TAG_BYTES = 16;

type Kek = Uint8Array & { readonly __brand: "Kek" };
type Dek = Uint8Array & { readonly __brand: "Dek" };

export class EnvelopeError extends Error {
  readonly code: "bad-kek" | "kek-missing" | "decrypt-failed";

  constructor(code: EnvelopeError["code"], detail: string) {
    super(detail);
    this.name = "EnvelopeError";
    this.code = code;
  }
}

function nodeCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

function brandKey<B extends string>(bytes: Uint8Array): Uint8Array & { readonly __brand: B } {
  return bytes as unknown as Uint8Array & { readonly __brand: B };
}

function asKek(bytes: Buffer): Kek {
  if (bytes.length !== 32) {
    throw new EnvelopeError("bad-kek", "NOSTR_SCHEDULER_KEK must be 32 bytes as hex or base64");
  }
  return brandKey(bytes);
}

export function platformKekIsSet(env: NodeJS.ProcessEnv = process.env): boolean {
  return kekFromEnv(env) !== null;
}

function kekFromEnv(env: NodeJS.ProcessEnv): Kek | null {
  const raw = env.NOSTR_SCHEDULER_KEK;
  if (raw === undefined || raw.trim() === "") return null;
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return asKek(Buffer.from(trimmed, "hex"));
  const url = trimmed.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  if (!/^[A-Za-z0-9_-]{43}$/.test(url)) {
    throw new EnvelopeError("bad-kek", "NOSTR_SCHEDULER_KEK must be 32 bytes as hex or base64");
  }
  return asKek(Buffer.from(url, "base64url"));
}

function sealBytes(key: Uint8Array, plaintext: Uint8Array, aad: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, ciphertext, tag]).toString("base64url");
}

function openBytes(key: Uint8Array, body: string, aad: string): Buffer {
  const packed = Buffer.from(body, "base64url");
  if (packed.length < IV_BYTES + TAG_BYTES) {
    throw new EnvelopeError("decrypt-failed", "ciphertext failed authentication");
  }
  const iv = packed.subarray(0, IV_BYTES);
  const tag = packed.subarray(packed.length - TAG_BYTES);
  const ciphertext = packed.subarray(IV_BYTES, packed.length - TAG_BYTES);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch (error) {
    if (error instanceof EnvelopeError) throw error;
    throw new EnvelopeError("decrypt-failed", "ciphertext failed authentication");
  }
}

function readDekFile(path: string, kek: Kek): Dek {
  let stored: string;
  try {
    stored = readFileSync(path, "utf8");
  } catch (error) {
    if (nodeCode(error) === "ENOENT") throw new EnvelopeError("decrypt-failed", "missing tenant key");
    throw error;
  }
  const trimmed = stored.trim();
  if (!trimmed.startsWith(KEY_PREFIX)) throw new EnvelopeError("decrypt-failed", "tenant key is unreadable");
  const raw = openBytes(kek, trimmed.slice(KEY_PREFIX.length), KEY_PREFIX);
  if (raw.length !== 32) throw new EnvelopeError("decrypt-failed", "tenant key is unreadable");
  return brandKey(raw);
}

function loadOrCreateDek(keyDir: string, kek: Kek): Dek {
  mkdirSync(keyDir, { recursive: true, mode: 0o700 });
  const path = join(keyDir, KEY_FILE);
  if (existsSync(path)) return readDekFile(path, kek);
  const dek = randomBytes(32);
  const body = `${KEY_PREFIX}${sealBytes(kek, dek, KEY_PREFIX)}`;
  try {
    writeFileSync(path, body, { encoding: "utf8", mode: 0o600, flag: "wx" });
  } catch (error) {
    if (nodeCode(error) === "EEXIST") return readDekFile(path, kek);
    throw error;
  }
  chmodSync(path, 0o600);
  return brandKey(dek);
}

export function sealFileText(plaintext: string, keyDir: string, env: NodeJS.ProcessEnv = process.env): string {
  const kek = kekFromEnv(env);
  if (!kek) return plaintext;
  const dek = loadOrCreateDek(keyDir, kek);
  return `${PAYLOAD_PREFIX}${sealBytes(dek, Buffer.from(plaintext, "utf8"), PAYLOAD_PREFIX)}`;
}

export function openFileText(stored: string, keyDir: string, env: NodeJS.ProcessEnv = process.env): string {
  const kek = kekFromEnv(env);
  if (!stored.startsWith(PAYLOAD_PREFIX)) return stored;
  if (!kek) throw new EnvelopeError("kek-missing", "NOSTR_SCHEDULER_KEK is required to read an encrypted file");
  const dek = readDekFile(join(keyDir, KEY_FILE), kek);
  return openBytes(dek, stored.slice(PAYLOAD_PREFIX.length).trim(), PAYLOAD_PREFIX).toString("utf8");
}

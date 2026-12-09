import { describe, expect, test } from "vitest";
import { bunkerUriFromScan } from "../web/src/bunker-scan.ts";

const pubkey = "ab".repeat(32);
const relay = "wss://relay.example";
const secret = "pairing-secret-value";
const bunkerUri = `bunker://${pubkey}?relay=${encodeURIComponent(relay)}&secret=${secret}`;

describe("bunkerUriFromScan", () => {
  test("accepts an Amber bunker QR payload", () => {
    expect(bunkerUriFromScan(`\n${bunkerUri}\n`)).toBe(bunkerUri);
  });

  test("accepts a wrapped QR and lowercases the pubkey", () => {
    const wrapped = `bunker://${pubkey.toUpperCase()}?\nrelay=${encodeURIComponent(relay)}&secret=${secret}`;
    expect(bunkerUriFromScan(wrapped)).toBe(bunkerUri);
  });

  test("rejects a nostrconnect QR meant for Amber to scan", () => {
    expect(() => bunkerUriFromScan(`nostrconnect://${pubkey}?relay=${encodeURIComponent(relay)}&secret=${secret}`)).toThrow(
      "That QR is for Amber to scan. Open Amber's bunker QR instead.",
    );
  });

  test("rejects a QR that is not a bunker link", () => {
    expect(() => bunkerUriFromScan("npub1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqs2qvq")).toThrow(
      "That QR is not a bunker link.",
    );
    expect(() => bunkerUriFromScan(`bunker://${pubkey}`)).toThrow("That QR is not a bunker link.");
  });
});

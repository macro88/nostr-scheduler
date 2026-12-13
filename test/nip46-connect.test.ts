import { describe, expect, test } from "vitest";
import { hexPubkey, type RelayUrl } from "../src/domain/brand.ts";
import { buildNostrConnectUri, pairingSecret, toBunkerUri } from "../src/signers/nip46.ts";

describe("nostrconnect pairing helpers", () => {
  test("builds a connect URI Amber can scan", () => {
    const secret = pairingSecret();
    const uri = buildNostrConnectUri({
      clientPubkey: hexPubkey("11".repeat(32)),
      relays: ["ws://127.0.0.1:7777" as RelayUrl],
      secret,
      name: "nostr-scheduler",
    });
    expect(uri.startsWith("nostrconnect://")).toBe(true);
    const parsed = new URL(uri);
    expect(parsed.searchParams.get("secret")).toBe(secret);
    expect(parsed.searchParams.get("perms")).toBe("sign_event:1,sign_event:27235");
    expect(parsed.searchParams.get("relay")).toBe("ws://127.0.0.1:7777");
  });

  test("rebuilds a bunker URI after Amber answers", () => {
    expect(
      toBunkerUri({
        pubkey: hexPubkey("22".repeat(32)),
        relays: ["ws://127.0.0.1:7777" as RelayUrl],
        secret: "abc",
      }),
    ).toBe("bunker://2222222222222222222222222222222222222222222222222222222222222222?relay=ws%3A%2F%2F127.0.0.1%3A7777&secret=abc");
  });
});

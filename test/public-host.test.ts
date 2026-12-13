import { randomBytes } from "node:crypto";
import { describe, expect, test } from "vitest";
import { EnvelopeError } from "../src/crypto/envelope.ts";
import { assertPublicHostEnv, readPublicHost } from "../src/http/public-host.ts";

describe("public host", () => {
  test("accepts a hostname and drops the default https port", () => {
    expect(readPublicHost(undefined)).toBeNull();
    expect(readPublicHost("  ")).toBeNull();
    expect(readPublicHost("Scheduler.Example.com:443")).toBe("scheduler.example.com");
    expect(readPublicHost("scheduler.example.com:8443")).toBe("scheduler.example.com:8443");
  });

  test("rejects a scheme, a path, and a loopback name", () => {
    expect(() => readPublicHost("https://scheduler.example.com")).toThrow(/hostname/);
    expect(() => readPublicHost("scheduler.example.com/mcp")).toThrow(/hostname/);
    expect(() => readPublicHost("127.0.0.1")).toThrow(/loopback/);
    expect(() => readPublicHost("localhost")).toThrow(/loopback/);
  });

  test("requires a platform key when a public host is set", () => {
    expect(assertPublicHostEnv({})).toBeNull();
    expect(() => assertPublicHostEnv({ NOSTR_SCHEDULER_PUBLIC_HOST: "scheduler.example.com" })).toThrow(/NOSTR_SCHEDULER_KEK/);
    expect(() => assertPublicHostEnv({ NOSTR_SCHEDULER_PUBLIC_HOST: "scheduler.example.com", NOSTR_SCHEDULER_KEK: "nope" })).toThrow(
      EnvelopeError,
    );
    const kek = randomBytes(32).toString("hex");
    expect(assertPublicHostEnv({ NOSTR_SCHEDULER_PUBLIC_HOST: "scheduler.example.com", NOSTR_SCHEDULER_KEK: kek })).toBe(
      "scheduler.example.com",
    );
  });
});

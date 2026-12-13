import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { InputError } from "../src/domain/brand.ts";
import { tenancyMode, tenantId } from "../src/domain/tenant.ts";
import { processDataDir, resolveDataDir } from "../src/tenancy/data-dir.ts";

const roots: string[] = [];

function root(): string {
  const dir = mkdtempSync(join(tmpdir(), "sched-tenant-"));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("tenantId", () => {
  test("rejects empty, parent segments, and slashes", () => {
    for (const raw of ["", "../x", "a/b", ".."]) {
      expect(() => tenantId(raw), raw).toThrow(InputError);
    }
  });

  test("accepts a short lowercase token", () => {
    expect(tenantId("acct_a")).toBe("acct_a");
    expect(tenantId("a".repeat(64))).toBe("a".repeat(64));
    expect(() => tenantId("a".repeat(65))).toThrow(InputError);
  });
});

describe("tenancyMode", () => {
  test("is on only when the variable is exactly on", () => {
    expect(tenancyMode({})).toBe("off");
    expect(tenancyMode({ NOSTR_SCHEDULER_TENANCY: "off" })).toBe("off");
    expect(tenancyMode({ NOSTR_SCHEDULER_TENANCY: "yes" })).toBe("off");
    expect(tenancyMode({ NOSTR_SCHEDULER_TENANCY: "on" })).toBe("on");
  });
});

describe("resolveDataDir", () => {
  test("returns the root when tenancy is off", () => {
    const data = root();
    const id = tenantId("acct_a");
    expect(resolveDataDir({ tenancy: "off", root: data })).toBe(data);
    expect(resolveDataDir({ tenancy: "off", root: data, tenantId: id })).toBe(data);
    expect(existsSync(join(data, "tenants"))).toBe(false);
  });

  test("joins tenants and the id, and creates that directory", () => {
    const data = root();
    const id = tenantId("acct_a");
    const dir = resolveDataDir({ tenancy: "on", root: data, tenantId: id });
    expect(dir).toBe(join(data, "tenants", "acct_a"));
    expect(statSync(dir).isDirectory()).toBe(true);
    expect(resolveDataDir({ tenancy: "on", root: data, tenantId: id })).toBe(dir);
  });

  test("refuses tenancy on without an id", () => {
    const data = root();
    expect(() => resolveDataDir({ tenancy: "on", root: data })).toThrow(InputError);
    expect(existsSync(join(data, "tenants"))).toBe(false);
  });

  test("uses the data root when tenancy is on and no tenant id is set", () => {
    const data = root();
    expect(processDataDir({ tenancy: "off", root: data, tenantId: "acct_a" })).toBe(data);
    expect(processDataDir({ tenancy: "on", root: data })).toBe(data);
    expect(processDataDir({ tenancy: "on", root: data, tenantId: "  " })).toBe(data);
    expect(existsSync(join(data, "tenants"))).toBe(false);
    expect(processDataDir({ tenancy: "on", root: data, tenantId: "acct_a" })).toBe(join(data, "tenants", "acct_a"));
    expect(() => processDataDir({ tenancy: "on", root: data, tenantId: "../x" })).toThrow(InputError);
  });

  test("keeps a file in one tenant directory out of the other", () => {
    const data = root();
    const a = resolveDataDir({ tenancy: "on", root: data, tenantId: tenantId("acct_a") });
    const b = resolveDataDir({ tenancy: "on", root: data, tenantId: tenantId("acct-b") });
    writeFileSync(join(a, "note.txt"), "only-a");
    expect(a).not.toBe(b);
    expect(existsSync(join(a, "note.txt"))).toBe(true);
    expect(existsSync(join(b, "note.txt"))).toBe(false);
  });
});

import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { AccountStore } from "../src/accounts/store.ts";
import { billingFromEnv } from "../src/billing/config.ts";
import { nullBilling, type LightningBilling } from "../src/billing/types.ts";
import { unixSeconds } from "../src/domain/brand.ts";
import { tenantId } from "../src/domain/tenant.ts";
import { createApp } from "../src/http/app.ts";
import { createMockSigner } from "../src/mock-signer/index.ts";
import { resolveDataDir } from "../src/tenancy/data-dir.ts";
import { readIssuedChallenge, signIssuedChallenge } from "./auth-http.ts";

const host = "127.0.0.1:4173";
const now = 1_700_000_000;
const mode = { NOSTR_SCHEDULER_MODE: "test" };
const dirs: string[] = [];
const closers: Array<() => void> = [];

type BillingBody = {
  status: string;
  priceSats: number;
  invoice?: { paymentRequest: string; checkingId: string };
};

type FakeBilling = {
  adapter: LightningBilling;
  invoices: { tenantId: string; amountSats: number; checkingId: string }[];
  pay: (checkingId: string) => void;
  silence: () => void;
};

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sched-bill-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fakeBilling(): FakeBilling {
  const paid = new Set<string>();
  const invoices: FakeBilling["invoices"] = [];
  let live = true;
  return {
    invoices,
    pay: (checkingId) => {
      paid.add(checkingId);
    },
    silence: () => {
      live = false;
    },
    adapter: {
      async createInvoice(input) {
        const checkingId = `chk_${invoices.length + 1}`;
        invoices.push({ tenantId: input.tenantId, amountSats: input.amountSats, checkingId });
        return {
          paymentHash: `hash_${checkingId}`,
          paymentRequest: `lnbc${input.amountSats}n1${checkingId}`,
          checkingId,
        };
      },
      async isPaid(checkingId) {
        if (!live) throw new Error("lnbits down");
        return paid.has(checkingId);
      },
    },
  };
}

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
  const body = (await verified.json()) as { token: string; tenantId: string };
  return { ...body, signer };
}

async function readBilling(app: ReturnType<typeof createApp>["app"], token: string): Promise<BillingBody> {
  const response = await app.request(`http://${host}/api/billing`, {
    headers: { host, cookie: `ns_session=${token}` },
  });
  expect(response.status).toBe(200);
  return (await response.json()) as BillingBody;
}

async function rpc(
  app: ReturnType<typeof createApp>["app"],
  method: string,
  params?: unknown,
  token?: string,
) {
  const headers: Record<string, string> = { host, "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  return app.request(`http://${host}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params === undefined ? {} : { params }) }),
  });
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("no port"));
        return;
      }
      resolve(address.port);
    });
  });
}

describe("Lightning signup", () => {
  test("NullBilling leaves a new account active and mint works", async () => {
    const setup = billingFromEnv({});
    expect(setup.enforced).toBe(false);
    expect(setup.priceSats).toBe(2100);
    expect(setup.adapter).toBe(nullBilling);
    await expect(setup.adapter.isPaid("none")).resolves.toBe(true);
    await expect(setup.adapter.createInvoice({ tenantId: "local", amountSats: 1, memo: "local" })).rejects.toThrow(
      /not configured/,
    );
    expect(billingFromEnv({ NOSTR_SCHEDULER_LNBITS_URL: "  ", NOSTR_SCHEDULER_LNBITS_ADMIN_KEY: " " }).enforced).toBe(false);

    const dir = tempDir();
    const { app } = open({ dataDir: dir });
    const session = await login(app);
    expect(await readBilling(app, session.token)).toEqual({ status: "active", priceSats: 2100 });
    const minted = await post(app, "/api/bots", { label: "grok" }, session.token);
    expect(minted.status).toBe(200);
    const again = await login(app, session.signer);
    expect(await readBilling(app, again.token)).toEqual({ status: "active", priceSats: 2100 });
  });

  test("an unpaid account cannot mint or call tools until check marks it paid", async () => {
    const fake = fakeBilling();
    const dir = tempDir();
    writeProfile(dir, "example");
    const { app } = open({
      dataDir: dir,
      billing: { enforced: true, priceSats: 2100, adapter: fake.adapter },
    });

    const listed = await rpc(app, "tools/list");
    expect(listed.status).toBe(200);
    const tools = (await listed.json()) as { result: { tools: { name: string }[] } };
    expect(tools.result.tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["get_team", "list_profiles", "suggest_post", "report_status"]),
    );
    const ready = await rpc(app, "initialize");
    expect((await ready.json()) as { result: { protocolVersion: string } }).toMatchObject({
      result: { protocolVersion: "2024-11-05" },
    });
    const blockedEarly = await rpc(app, "tools/call", { name: "get_team", arguments: { profileId: "example" } });
    expect(await blockedEarly.json()).toMatchObject({ error: { code: -32000, message: "unpaid" } });

    const session = await login(app);
    expect(await readBilling(app, session.token)).toEqual({ status: "unpaid", priceSats: 2100 });
    const denied = await post(app, "/api/bots", { label: "grok" }, session.token);
    expect(denied.status).toBe(402);
    expect(await denied.json()).toEqual({ error: "unpaid" });

    const [issued, duplicate] = await Promise.all([
      post(app, "/api/billing/invoice", {}, session.token),
      post(app, "/api/billing/invoice", {}, session.token),
    ]);
    expect(issued.status).toBe(200);
    expect(duplicate.status).toBe(200);
    const invoice = (await issued.json()) as BillingBody;
    expect(await duplicate.json()).toEqual(invoice);
    expect(invoice).toEqual({
      status: "unpaid",
      priceSats: 2100,
      invoice: { paymentRequest: "lnbc2100n1chk_1", checkingId: "chk_1" },
    });
    expect(JSON.stringify(invoice)).not.toContain("hash_");
    expect(fake.invoices).toEqual([{ tenantId: "local", amountSats: 2100, checkingId: "chk_1" }]);

    const waiting = await post(app, "/api/billing/check", {}, session.token);
    expect(await waiting.json()).toEqual(invoice);
    for (const name of ["get_team", "suggest_post", "report_status"]) {
      const response = await rpc(app, "tools/call", { name, arguments: { profileId: "example" } });
      expect(await response.json()).toMatchObject({ error: { message: "unpaid" } });
    }

    const checkingId = invoice.invoice?.checkingId;
    if (!checkingId) throw new Error("missing invoice");
    fake.pay(checkingId);
    const paid = await post(app, "/api/billing/check", {}, session.token);
    expect(paid.status).toBe(200);
    expect(await paid.json()).toEqual({ status: "active", priceSats: 2100 });
    fake.silence();
    const still = await post(app, "/api/billing/check", {}, session.token);
    expect(await still.json()).toEqual({ status: "active", priceSats: 2100 });
    const idle = await post(app, "/api/billing/invoice", {}, session.token);
    expect(await idle.json()).toEqual({ status: "active", priceSats: 2100 });
    expect(fake.invoices).toHaveLength(1);

    const returned = await login(app, session.signer);
    expect(await readBilling(app, returned.token)).toEqual({ status: "active", priceSats: 2100 });
    const minted = await post(app, "/api/bots", { label: "grok" }, returned.token);
    expect(minted.status).toBe(200);
    const secret = (await minted.json()) as { token: string };
    expect(secret.token.startsWith("nsb_")).toBe(true);
    const called = await rpc(app, "tools/call", { name: "get_team", arguments: { profileId: "example" } }, secret.token);
    expect(called.status).toBe(200);
    const body = (await called.json()) as { result?: { content: { text: string }[] }; error?: { message: string } };
    expect(body.error).toBeUndefined();
    expect(body.result?.content[0]?.text).toContain("example");
  });

  test("paying one tenant does not activate another", async () => {
    const fake = fakeBilling();
    const root = tempDir();
    const { app } = open({
      dataDir: root,
      tenancy: "on",
      billing: { enforced: true, priceSats: 21, adapter: fake.adapter },
    });
    const first = await login(app);
    const second = await login(app);
    expect(first.tenantId).not.toBe(second.tenantId);
    const invoiceA = (await (await post(app, "/api/billing/invoice", {}, first.token)).json()) as BillingBody;
    const invoiceB = (await (await post(app, "/api/billing/invoice", {}, second.token)).json()) as BillingBody;
    expect(invoiceA.priceSats).toBe(21);
    expect(invoiceA.invoice?.checkingId).not.toBe(invoiceB.invoice?.checkingId);
    const idA = invoiceA.invoice?.checkingId;
    if (!idA) throw new Error("missing invoice");
    fake.pay(idA);
    expect(await (await post(app, "/api/billing/check", {}, first.token)).json()).toMatchObject({ status: "active" });
    expect(await (await post(app, "/api/billing/check", {}, second.token)).json()).toMatchObject({ status: "unpaid" });
    expect((await post(app, "/api/bots", { label: "beta" }, second.token)).status).toBe(402);
    const minted = await post(app, "/api/bots", { label: "alpha" }, first.token);
    expect(minted.status).toBe(200);
    const tokenA = ((await minted.json()) as { token: string }).token;
    const dirA = resolveDataDir({ tenancy: "on", root, tenantId: tenantId(first.tenantId) });
    writeProfile(dirA, "alpha");
    const allowed = await rpc(app, "tools/call", { name: "get_team", arguments: { profileId: "alpha" } }, tokenA);
    expect(await allowed.json()).toMatchObject({ result: { content: [{ text: expect.stringContaining("alpha") }] } });

    const store = new AccountStore(root, "on");
    let forged = "";
    try {
      forged = store.mintBot({ tenantId: tenantId(second.tenantId), label: "forged", createdAt: unixSeconds(now) }).token;
    } finally {
      store.close();
    }
    const denied = await rpc(app, "tools/call", { name: "get_team", arguments: { profileId: "alpha" } }, forged);
    expect(await denied.json()).toMatchObject({ error: { message: "unpaid" } });
  });

  test("a billing route without a session is unauthorized", async () => {
    const { app } = open({ dataDir: tempDir(), billing: { enforced: true, priceSats: 2100, adapter: fakeBilling().adapter } });
    const response = await app.request(`http://${host}/api/billing`, { headers: { host } });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
  });
});

describe("LNbits adapter", () => {
  test("posts an invoice and reads the paid flag", async () => {
    const seen: { method?: string; key?: string | string[]; path?: string; body?: unknown }[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        seen.push({
          method: req.method,
          key: req.headers["x-api-key"],
          path: req.url,
          body: raw ? (JSON.parse(raw) as unknown) : undefined,
        });
        if (req.method === "POST") {
          res.writeHead(201, { "content-type": "application/json" });
          res.end(JSON.stringify({ payment_hash: "abc", payment_request: "lnbc1test", checking_id: "abc" }));
          return;
        }
        const paid = req.url === "/api/v1/payments/abc";
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ paid }));
      });
    });
    const port = await listen(server);
    closers.push(() => server.close());
    const setup = billingFromEnv({
      NOSTR_SCHEDULER_LNBITS_URL: `http://127.0.0.1:${port}/`,
      NOSTR_SCHEDULER_LNBITS_ADMIN_KEY: " invoice-key ",
      NOSTR_SCHEDULER_PRICE_SATS: "2100",
    });
    expect(setup.enforced).toBe(true);
    const invoice = await setup.adapter.createInvoice({ tenantId: "local", amountSats: 2100, memo: "nostr-scheduler local" });
    expect(invoice).toEqual({ paymentHash: "abc", paymentRequest: "lnbc1test", checkingId: "abc" });
    expect(seen[0]).toEqual({
      method: "POST",
      key: "invoice-key",
      path: "/api/v1/payments",
      body: { out: false, amount: 2100, unit: "sat", memo: "nostr-scheduler local" },
    });
    await expect(setup.adapter.isPaid("abc")).resolves.toBe(true);
    await expect(setup.adapter.isPaid("other")).resolves.toBe(false);
  });

  test("rejects a partial LNbits config, a bad price, and a failed invoice", async () => {
    expect(() => billingFromEnv({ NOSTR_SCHEDULER_LNBITS_URL: "http://127.0.0.1:9" })).toThrow(/both/);
    expect(() => billingFromEnv({ NOSTR_SCHEDULER_LNBITS_ADMIN_KEY: "k" })).toThrow(/both/);
    expect(() => billingFromEnv({ NOSTR_SCHEDULER_PRICE_SATS: "0" })).toThrow(/positive integer/);
    expect(() =>
      billingFromEnv({ NOSTR_SCHEDULER_LNBITS_URL: "http://user:pass@127.0.0.1", NOSTR_SCHEDULER_LNBITS_ADMIN_KEY: "k" }),
    ).toThrow(/username/);
    const server = createServer((_req, res) => {
      res.writeHead(502);
      res.end("no");
    });
    const port = await listen(server);
    closers.push(() => server.close());
    const billing = billingFromEnv({
      NOSTR_SCHEDULER_LNBITS_URL: `http://127.0.0.1:${port}`,
      NOSTR_SCHEDULER_LNBITS_ADMIN_KEY: "k",
    });
    await expect(billing.adapter.createInvoice({ tenantId: "local", amountSats: 2100, memo: "x" })).rejects.toThrow(
      /LNbits request failed \(502\)/,
    );
  });
});

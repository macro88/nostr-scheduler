import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Context } from "hono";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { localTenant, mcpRequiresBearer, readBearer } from "../accounts/bots.ts";
import { AccountStore, ProfileLinkTaken, type ChallengeRow, type ProfileLink } from "../accounts/store.ts";
import { defaultBilling, type BillingSetup } from "../billing/config.ts";
import { billingView, issueInvoice, settlePayment } from "../billing/service.ts";
import { openingBillingStatus } from "../billing/types.ts";
import {
  AUTH_METHOD,
  authChallengeId,
  authEventFrom,
  authProofEvent,
  challengeExpired,
  decodeNostrAuthorization,
  proofPath,
  readMasterNpub,
  readRequestHost,
  rejectAuthProof,
  type AuthProofSubmission,
  type ChallengePurpose,
} from "../auth/challenge.ts";
import { loginConnectExpired, loginConnectId, loginConnectRelays, type LoginConnectPending } from "../auth/connect.ts";
import { npubFromPubkey, pubkeyFromNpub } from "../domain/bech32.ts";
import { hexPubkey, InputError, researchId, signature, suggestionId, unixSeconds, type HexPubkey, type Npub } from "../domain/brand.ts";
import { parseDraft } from "../domain/draft.ts";
import { signAheadSeconds } from "../domain/defaults.ts";
import { assertValueHasNoPrivateKey, containsPrivateKey, PrivateKeyInContentError } from "../domain/private-key.ts";
import { systemNow } from "../signers/batch.ts";
import { mediaUploadConfigured, uploadMediaFile } from "../media/upload.ts";
import {
  BunkerPubkeyMismatch,
  buildNostrConnectUri,
  connectBunker,
  openNostrConnect,
  pairFromNostrConnect,
  pairingSecret,
  parseBunkerUri,
  signWithBunker,
} from "../signers/nip46.ts";
import { loadOrCreateSession, wipeSession, type SessionLoadOptions } from "../signers/nip46-session.ts";
import { memorySessionStore } from "../signers/session-store.ts";
import { createMockSigner } from "../mock-signer/index.ts";
import { runtimeMode, type RuntimeMode } from "../mode.ts";
import { loadProfiles } from "../profiles/load.ts";
import { publicSigner } from "../profiles/load.ts";
import { setProfileSigner } from "../profiles/save.ts";
import { publishDue } from "../publisher/publish.ts";
import { hourHintText } from "../research/hints.ts";
import { loadDashboard, parseTimeframe, type QueueFact } from "../research/dashboard.ts";
import { scanPerformance } from "../research/performance.ts";
import { lookupProfile, lookupSubject, lookupWindow, parseLookupLimit, parseLookupRange } from "../research/profile-lookup.ts";
import { ResearchStore } from "../research/store.ts";
import { handleRpc } from "../mcp/server.ts";
import { TeamStore } from "../team/store.ts";
import { publishToRelay } from "../test-relay/client.ts";
import type { TenancyMode, TenantId } from "../domain/tenant.ts";
import { resolveDataDir } from "../tenancy/data-dir.ts";
import type { Profile, UnixSeconds, WorkItem } from "../domain/types.ts";
import { WorkStore } from "../work/store.ts";
import { contextFor } from "./context.ts";
import {
  acceptSigned,
  blankCursor,
  fireTimes,
  nextUnsigned,
  previewOf,
  shiftDraft,
  type SignCursor,
} from "./sign-batch.ts";
import {
  authChallengeSchema,
  authConnectAwaitSchema,
  authConnectSchema,
  authEventSchema,
  authVerifyBunkerSchema,
  authVerifySchema,
  botLabelSchema,
  bunkerSchema,
  composeSchema,
  manualDraftSchema,
  contextSchema,
  discardSchema,
  editSchema,
  profileActionSchema,
  rejectSchema,
  rescheduleSchema,
  signNextSchema,
  signSubmitSchema,
  suggestionSchema,
} from "./schema.ts";
import { mountProfileRoutes } from "./profile-routes.ts";
import { cadenceOf, profileJson } from "./profile-view.ts";
import { absoluteRequestUrl, readPublicHost } from "./public-host.ts";
import { createGuard, issueSession, readSession } from "./security.ts";

type Listener = (data: string) => void;

const linkedProfilePubkeys = new AsyncLocalStorage<ReadonlySet<string>>();

function linkView(link: ProfileLink, master: HexPubkey) {
  return {
    npub: link.profileNpub,
    pubkey: link.profilePubkey,
    linkedAt: link.linkedAt,
    master: link.profilePubkey === master,
  };
}

export type AppOptions = {
  dataDir: string;
  dataRoot?: string;
  now?: () => UnixSeconds;
  staticDir?: string;
  tenancy?: TenancyMode;
  mode?: RuntimeMode;
  billing?: BillingSetup;
};

function queueFact(item: WorkItem): QueueFact {
  if (item.status === "sent") return { status: "sent", publishedAt: item.publishedAt };
  if (item.status === "draft" || item.status === "suggestion" || item.status === "approved" || item.status === "signed" || item.status === "queued") {
    return { status: item.status };
  }
  return { status: "other" };
}

function itemView(item: ReturnType<WorkStore["get"]>) {
  const events =
    item.status === "signed" || item.status === "queued" || item.status === "sent" || item.status === "failed" || item.status === "missed"
      ? item.events.map((event) => ({
          id: event.id,
          content: event.content,
          created_at: event.created_at,
          tags: event.tags,
        }))
      : undefined;
  return {
    id: item.id,
    profileId: item.profileId,
    origin: item.origin,
    status: item.status,
    fireAt: fireTimes(item),
    preview: previewOf(item),
    rationale: "rationale" in item ? item.rationale : undefined,
    createdAt: "createdAt" in item ? item.createdAt : undefined,
    reason: "reason" in item ? item.reason : undefined,
    draft: "draft" in item ? item.draft : undefined,
    events,
    results: item.status === "sent" || item.status === "failed" ? item.results : undefined,
    lateBySeconds: item.status === "missed" ? item.lateBySeconds : undefined,
  };
}

export function createApp(options: AppOptions) {
  const profilesPath = join(options.dataDir, "profiles.yaml");
  const store = new WorkStore(join(options.dataDir, "app.sqlite"));
  const research = new ResearchStore(join(options.dataDir, "research.sqlite"));
  const team = new TeamStore(options.dataDir);
  const now = () => options.now?.() ?? systemNow();
  const tenancy = options.tenancy ?? "off";
  const dataRoot = options.dataRoot ?? options.dataDir;
  const mode = options.mode ?? runtimeMode();
  const accounts = new AccountStore(options.dataDir, tenancy);
  const billing = options.billing ?? defaultBilling();
  const guard = createGuard();
  const publicHost = readPublicHost(process.env.NOSTR_SCHEDULER_PUBLIC_HOST);
  const authenticated = new Map<string, { npub: Npub; tenantId: TenantId; pubkey: HexPubkey }>();
  let demoSigner: ReturnType<typeof createMockSigner> | undefined;
  const listeners = new Set<Listener>();
  const cursors = new Map<string, SignCursor>();
  const connectSecrets = new Map<string, { secret: string; relays: Profile["relays"]["configured"] }>();
  const loginConnects = new Map<string, LoginConnectPending>();
  const loginConnectBusy = new Set<string>();
  const sessionOptions: SessionLoadOptions =
    runtimeMode() === "test" || runtimeMode() === "demo" ? { store: memorySessionStore() } : {};
  const notify = () => {
    for (const listener of listeners) listener("changed");
  };
  const profiles = (): Profile[] => (existsSync(profilesPath) ? loadProfiles(profilesPath) : []);
  const allowedPubkeys = (): ReadonlySet<string> | undefined => linkedProfilePubkeys.getStore();
  const visibleProfiles = (): Profile[] => {
    const allowed = allowedPubkeys();
    const all = profiles();
    if (!allowed) return all;
    return all.filter((item) => allowed.has(item.pubkey));
  };
  const profile = (id: string) => {
    const found = profiles().find((item) => item.id === id);
    if (!found) throw new Error(`no profile ${id}`);
    const allowed = allowedPubkeys();
    if (allowed && !allowed.has(found.pubkey)) throw new InputError("profileId", "That profile is not linked to this account.");
    return found;
  };
  const app = new Hono();
  app.use("*", guard.middleware);
  app.onError((error, c) => {
    if (error instanceof PrivateKeyInContentError) return c.json({ error: error.message, code: error.code }, 400);
    return c.json({ error: error.message }, 400);
  });
  type McpBundle = {
    profiles: () => Profile[];
    store: WorkStore;
    team: TeamStore;
    research: ResearchStore;
    dataDir: string;
    tenantId: TenantId;
    notifyCall: boolean;
    close: () => void;
  };
  const openMcp = (dir: string, tenant: TenantId): McpBundle => {
    if (resolve(dir) === resolve(options.dataDir)) {
      return { profiles, store, team, research, dataDir: options.dataDir, tenantId: tenant, notifyCall: true, close: () => undefined };
    }
    const localStore = new WorkStore(join(dir, "app.sqlite"));
    const localTeam = new TeamStore(dir);
    const localResearch = new ResearchStore(join(dir, "research.sqlite"));
    const localProfiles = join(dir, "profiles.yaml");
    return {
      profiles: () => (existsSync(localProfiles) ? loadProfiles(localProfiles) : []),
      store: localStore,
      team: localTeam,
      research: localResearch,
      dataDir: dir,
      tenantId: tenant,
      notifyCall: false,
      close: () => {
        localTeam.close();
        localResearch.close();
        localStore.close();
      },
    };
  };
  const mcpBundle = (c: Context): McpBundle | Response => {
    const bearer = readBearer(c.req.header("authorization"));
    if (!bearer.present) {
      if (mcpRequiresBearer(tenancy)) return c.json({ error: "unauthorized" }, 401);
      return openMcp(options.dataDir, localTenant());
    }
    if (!bearer.token) return c.json({ error: "unauthorized" }, 401);
    const bot = accounts.authenticateBot(bearer.token);
    if (!bot || (tenancy === "off" && bot.tenantId !== localTenant())) return c.json({ error: "unauthorized" }, 401);
    return openMcp(resolveDataDir({ tenancy, root: dataRoot, tenantId: bot.tenantId }), bot.tenantId);
  };
  const mcpResponse = async (c: Context, bundle: McpBundle) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
    }
    const message = raw as { id?: number | string | null; method?: string; params?: unknown };
    const hasId = typeof message.id === "string" || typeof message.id === "number";
    if (message.method === "tools/call" && billing.enforced && !accounts.hasActiveAccount(bundle.tenantId)) {
      if (!hasId) return c.body(null, 202);
      return c.json({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: "unpaid" } }, 200);
    }
    try {
      const result = await handleRpc(
        {
          profiles: bundle.profiles(),
          store: bundle.store,
          now,
          team: bundle.team,
          research: bundle.research,
          dataDir: bundle.dataDir,
        },
        message,
      );
      if (message.method === "tools/call" && bundle.notifyCall) notify();
      if (result === null || !hasId) return c.body(null, 202);
      return c.json({ jsonrpc: "2.0", id: message.id, result });
    } catch (error) {
      if (!hasId) return c.body(null, 202);
      const text = error instanceof Error ? error.message : "request failed";
      return c.json({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: text } }, 200);
    }
  };
  app.post("/mcp", async (c) => {
    const opened = mcpBundle(c);
    if (opened instanceof Response) return opened;
    try {
      return await mcpResponse(c, opened);
    } finally {
      opened.close();
    }
  });

  app.get("/api/session", (c) => c.json({ token: issueSession(c, guard.sessions) }));
  const rejectAuth = (
    c: Context,
    code: "unknown_challenge" | "npub_mismatch" | "reused" | "expired" | "bad_signature",
  ) => c.json({ error: code }, 401);
  const requestEncrypted = (c: Context): boolean => {
    try {
      return new URL(c.req.url).protocol === "https:";
    } catch {
      return false;
    }
  };
  const verifyUrlFor = (c: Context, purpose: ChallengePurpose): string =>
    absoluteRequestUrl({
      host: readRequestHost(c.req.header("host") ?? ""),
      path: proofPath(purpose),
      forwardedProto: c.req.header("x-forwarded-proto"),
      encrypted: requestEncrypted(c),
      publicHost,
    });
  const proofEvent = (c: Context, row: ChallengeRow) =>
    authProofEvent({
      verifyUrl: verifyUrlFor(c, row.purpose),
      challengeId: row.id,
      issuedAt: row.createdAt,
      pubkey: pubkeyFromNpub(row.npub),
    });
  const issueChallenge = (c: Context, row: ChallengeRow) =>
    c.json({
      challengeId: row.id,
      verifyUrl: verifyUrlFor(c, row.purpose),
      method: AUTH_METHOD,
      event: proofEvent(c, row),
    });
  const acceptChallenge = (
    c: Context,
    purpose: ChallengePurpose,
    claimed: Npub,
    challengeId: string,
    proof: AuthProofSubmission,
  ): { pubkey: HexPubkey; at: UnixSeconds } | Response => {
    const row = accounts.getChallenge(challengeId);
    if (!row || row.purpose !== purpose) return rejectAuth(c, "unknown_challenge");
    if (row.npub !== claimed) return rejectAuth(c, "npub_mismatch");
    const pubkey = pubkeyFromNpub(claimed);
    if (proof.kind === "event" && proof.event.pubkey !== pubkey) return rejectAuth(c, "npub_mismatch");
    if (row.usedAt !== null) return rejectAuth(c, "reused");
    const at = now();
    if (challengeExpired(row.createdAt, at)) return rejectAuth(c, "expired");
    const failure = rejectAuthProof({ expected: proofEvent(c, row), proof, now: at });
    if (failure) return rejectAuth(c, failure);
    if (!accounts.markUsed(row.id, at)) return rejectAuth(c, "reused");
    return { pubkey, at };
  };
  const finishLogin = (c: Context, masterNpub: Npub, challengeId: string, proof: AuthProofSubmission) => {
    const accepted = acceptChallenge(c, "login", masterNpub, challengeId, proof);
    if (accepted instanceof Response) return accepted;
    const account = accounts.upsertAccount({
      npub: masterNpub,
      pubkey: accepted.pubkey,
      createdAt: accepted.at,
      billingStatus: openingBillingStatus(billing.enforced),
    });
    const token = issueSession(c, guard.sessions);
    authenticated.set(token, { npub: account.masterNpub, tenantId: account.tenantId, pubkey: account.masterPubkey });
    return c.json({ token, npub: account.masterNpub, tenantId: account.tenantId });
  };
  app.get("/api/auth/session", (c) => {
    const required = mode !== "test";
    const mock = mode === "demo" || mode === "test";
    const token = readSession(c);
    const known = token ? authenticated.get(token) : undefined;
    if (!token || !known || !guard.sessions.has(token)) return c.json({ authenticated: false, required, mock });
    return c.json({ authenticated: true, required, mock, token, npub: known.npub, tenantId: known.tenantId });
  });
  app.post("/api/auth/challenge", async (c) => {
    const body = authChallengeSchema.parse(await c.req.json());
    const masterNpub = readMasterNpub(body.npub);
    const host = readRequestHost(c.req.header("host") ?? "");
    const row = accounts.insertChallenge({ npub: masterNpub, domain: host, createdAt: now() });
    return issueChallenge(c, row);
  });
  app.post("/api/auth/verify", async (c) => {
    const header = c.req.header("authorization");
    if (header && /^nostr\b/i.test(header.trim())) {
      const parsed = authEventSchema.safeParse(decodeNostrAuthorization(header));
      if (!parsed.success) return rejectAuth(c, "bad_signature");
      const event = authEventFrom(parsed.data);
      const challengeId = authChallengeId(event.tags);
      if (!challengeId) return rejectAuth(c, "bad_signature");
      let claimed: Npub;
      try {
        claimed = npubFromPubkey(hexPubkey(event.pubkey));
      } catch {
        return rejectAuth(c, "bad_signature");
      }
      return finishLogin(c, claimed, challengeId, { kind: "event", event });
    }
    const body = authVerifySchema.parse(await c.req.json());
    const claimed = readMasterNpub(body.npub);
    if ("event" in body) {
      return finishLogin(c, claimed, body.challengeId, { kind: "event", event: authEventFrom(body.event) });
    }
    return finishLogin(c, claimed, body.challengeId, { kind: "signature", signature: signature(body.signature) });
  });
  const pairedBunker = (master: Npub): string | null => {
    const found = profiles().find(
      (item) => item.npub === master && item.signer.kind === "nip46" && item.signer.bunkerUri.trim() !== "",
    );
    return found?.signer.kind === "nip46" ? found.signer.bunkerUri : null;
  };
  app.post("/api/auth/verify-bunker", async (c) => {
    const body = authVerifyBunkerSchema.parse(await c.req.json());
    const masterNpub = readMasterNpub(body.npub);
    const row = accounts.getChallenge(body.challengeId);
    if (!row || row.purpose !== "login") return rejectAuth(c, "unknown_challenge");
    if (row.npub !== masterNpub) return rejectAuth(c, "npub_mismatch");
    if (row.usedAt !== null) return rejectAuth(c, "reused");
    if (challengeExpired(row.createdAt, now())) return rejectAuth(c, "expired");
    const bunkerUri = body.bunkerUri ?? pairedBunker(masterNpub);
    if (!bunkerUri) return c.json({ error: "bunker_required" }, 400);
    assertValueHasNoPrivateKey(bunkerUri);
    try {
      parseBunkerUri(bunkerUri);
    } catch {
      return c.json({ error: "bunker_invalid" }, 400);
    }
    const pubkey = pubkeyFromNpub(masterNpub);
    const event = proofEvent(c, row);
    let sig: string;
    try {
      sig = await signWithBunker({
        bunkerUri,
        userPubkey: pubkey,
        sessionDir: join(options.dataDir, "nip46"),
        now,
        session: sessionOptions,
        event,
      });
    } catch (error) {
      if (error instanceof BunkerPubkeyMismatch) return c.json({ error: error.code }, 401);
      return c.json({ error: "bunker_failed" }, 401);
    }
    return finishLogin(c, masterNpub, body.challengeId, { kind: "signature", signature: signature(sig) });
  });
  const readAuthBody = async (c: Context): Promise<unknown> => {
    const raw = await c.req.text();
    if (containsPrivateKey(raw)) assertValueHasNoPrivateKey(raw);
    if (raw.trim() === "") return {};
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      throw new InputError("body", "expected JSON");
    }
  };
  const sweepLoginConnects = (at: UnixSeconds) => {
    for (const [id, row] of loginConnects) {
      if (loginConnectExpired(row.createdAt, at)) loginConnects.delete(id);
    }
  };
  const optionalNpub = (value: string | undefined): Npub | undefined => (value === undefined ? undefined : readMasterNpub(value));
  app.post("/api/auth/connect", async (c) => {
    const body = authConnectSchema.parse(await readAuthBody(c));
    const claimed = optionalNpub(body.npub);
    const relays = loginConnectRelays();
    const at = now();
    sweepLoginConnects(at);
    const session = loadOrCreateSession(join(options.dataDir, "nip46"), sessionOptions);
    const secret = pairingSecret();
    const id = loginConnectId();
    const pending: LoginConnectPending = claimed ? { id, secret, relays, createdAt: at, npub: claimed } : { id, secret, relays, createdAt: at };
    loginConnects.set(id, pending);
    const connectUri = buildNostrConnectUri({
      clientPubkey: session.pubkey,
      relays,
      secret,
      name: "nostr-scheduler",
    });
    return c.json({ pendingId: id, connectUri, relays });
  });
  app.post("/api/auth/connect/await", async (c) => {
    const body = authConnectAwaitSchema.parse(await readAuthBody(c));
    const claimed = optionalNpub(body.npub);
    const at = now();
    const pending = loginConnects.get(body.pendingId);
    sweepLoginConnects(at);
    if (!pending) return c.json({ error: "unknown_connect" }, 400);
    if (loginConnectExpired(pending.createdAt, at)) {
      loginConnects.delete(pending.id);
      return c.json({ error: "connect_expired" }, 400);
    }
    if (claimed && pending.npub && claimed !== pending.npub) return c.json({ error: "npub_mismatch" }, 400);
    if (loginConnectBusy.has(pending.id)) return c.json({ error: "connect_busy" }, 409);
    const expected = claimed ?? pending.npub;
    loginConnectBusy.add(pending.id);
    try {
      const opened = await openNostrConnect({
        sessionDir: join(options.dataDir, "nip46"),
        relays: pending.relays,
        secret: pending.secret,
        now,
        session: sessionOptions,
      });
      const masterNpub = npubFromPubkey(opened.userPubkey);
      if (expected && masterNpub !== expected) {
        loginConnects.delete(pending.id);
        return c.json({ error: "bunker_mismatch" }, 401);
      }
      const host = readRequestHost(c.req.header("host") ?? "");
      const row = accounts.insertChallenge({ npub: masterNpub, domain: host, createdAt: now() });
      let sig: string;
      try {
        sig = await opened.signAuthEvent(proofEvent(c, row));
      } catch (error) {
        if (error instanceof BunkerPubkeyMismatch) return c.json({ error: error.code }, 401);
        return c.json({ error: "bunker_failed" }, 401);
      }
      loginConnects.delete(pending.id);
      return finishLogin(c, masterNpub, row.id, { kind: "signature", signature: signature(sig) });
    } catch (error) {
      if (error instanceof BunkerPubkeyMismatch) return c.json({ error: error.code }, 401);
      const message = error instanceof Error ? error.message : "";
      if (/did not connect in time/i.test(message)) return c.json({ error: "connect_timeout" }, 401);
      if (/pairing relay connection failed/i.test(message)) return c.json({ error: "connect_relay" }, 502);
      return c.json({ error: "bunker_failed" }, 401);
    } finally {
      loginConnectBusy.delete(pending.id);
    }
  });
  app.post("/api/auth/mock", (c) => {
    if (mode !== "test" && mode !== "demo") return c.json({ error: "not found" }, 404);
    const signer = demoSigner ?? (demoSigner = createMockSigner());
    const host = readRequestHost(c.req.header("host") ?? "");
    const row = accounts.insertChallenge({ npub: signer.npub, domain: host, createdAt: now() });
    const event = proofEvent(c, row);
    const signed = signer.signFixture({
      kind: event.kind,
      created_at: unixSeconds(event.created_at),
      tags: event.tags,
      content: event.content,
    });
    return finishLogin(c, signer.npub, row.id, { kind: "signature", signature: signature(signed.sig) });
  });
  const accountOf = (c: Context) => {
    const token = readSession(c);
    const known = token ? authenticated.get(token) : undefined;
    if (!token || !known || !guard.sessions.has(token)) return null;
    return known;
  };
  const signedInAccount = (c: Context) => {
    const session = accountOf(c);
    if (!session) return null;
    return accounts.getByPubkey(session.pubkey);
  };
  app.use("/api/*", async (c, next) => {
    if (tenancy !== "on") {
      await next();
      return;
    }
    const session = accountOf(c);
    if (!session) {
      await next();
      return;
    }
    const allowed = new Set(accounts.listLinks(session.pubkey).map((link) => link.profilePubkey));
    await linkedProfilePubkeys.run(allowed, async () => {
      await next();
    });
  });
  app.get("/api/billing", (c) => {
    const account = signedInAccount(c);
    if (!account) return c.json({ error: "unauthorized" }, 401);
    return c.json(billingView(billing, account, accounts.invoiceFor(account.masterPubkey)));
  });
  app.post("/api/billing/invoice", async (c) => {
    const account = signedInAccount(c);
    if (!account) return c.json({ error: "unauthorized" }, 401);
    return c.json(await issueInvoice(billing, accounts, account));
  });
  app.post("/api/billing/check", async (c) => {
    const account = signedInAccount(c);
    if (!account) return c.json({ error: "unauthorized" }, 401);
    return c.json(await settlePayment(billing, accounts, account));
  });
  app.get("/api/bots", (c) => {
    const account = accountOf(c);
    if (!account) return c.json({ error: "unauthorized" }, 401);
    const bots = accounts.listBots(account.tenantId).map((bot) => ({
      id: bot.id,
      label: bot.label,
      scopes: bot.scopes,
      createdAt: bot.createdAt,
      revokedAt: bot.revokedAt,
    }));
    return c.json({ bots });
  });
  app.post("/api/bots", async (c) => {
    const account = accountOf(c);
    if (!account) return c.json({ error: "unauthorized" }, 401);
    const row = accounts.getByPubkey(account.pubkey);
    if (!row) return c.json({ error: "unauthorized" }, 401);
    if (billing.enforced && row.billingStatus !== "active") return c.json({ error: "unpaid" }, 402);
    const body = botLabelSchema.parse(await c.req.json());
    assertValueHasNoPrivateKey(body.label);
    const minted = accounts.mintBot({ tenantId: row.tenantId, label: body.label, createdAt: now() });
    return c.json({ id: minted.id, label: minted.label, token: minted.token });
  });
  app.post("/api/bots/:id/revoke", (c) => {
    const account = accountOf(c);
    if (!account) return c.json({ error: "unauthorized" }, 401);
    const revoked = accounts.revokeBot(account.tenantId, c.req.param("id"), now());
    if (!revoked) return c.json({ error: "not found" }, 404);
    return c.json({ id: revoked.id, label: revoked.label, revokedAt: revoked.revokedAt });
  });
  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      const listener = (data: string) => {
        void stream.writeSSE({ data });
      };
      listeners.add(listener);
      stream.onAbort(() => {
        listeners.delete(listener);
      });
      await stream.writeSSE({ data: "ready" });
      let wakes = 0;
      while (!stream.aborted) {
        await stream.sleep(1000);
        if (team.changedElsewhere()) notify();
        wakes += 1;
        if (wakes % 15 === 0) await stream.writeSSE({ event: "ping", data: "1" });
      }
    }),
  );
  app.get("/api/team", (c) => {
    const profileId = c.req.query("profileId");
    if (!profileId) throw new InputError("profileId", "Choose a profile.");
    return c.json(team.view(profile(profileId), now()));
  });
  const queuedOrSigned = (item: Profile) =>
    store.list(item.id).filter((row) => row.status === "queued" || row.status === "signed").length;
  app.get("/api/profiles/links", (c) => {
    const session = accountOf(c);
    if (!session) return c.json({ error: "unauthorized" }, 401);
    return c.json({
      enforced: tenancy === "on",
      links: accounts.listLinks(session.pubkey).map((link) => linkView(link, session.pubkey)),
    });
  });
  app.post("/api/profiles/links/challenge", async (c) => {
    const session = accountOf(c);
    if (!session) return c.json({ error: "unauthorized" }, 401);
    const body = authChallengeSchema.parse(await c.req.json());
    const candidate = readMasterNpub(body.npub);
    const host = readRequestHost(c.req.header("host") ?? "");
    const row = accounts.insertChallenge({ npub: candidate, domain: host, createdAt: now(), purpose: "link" });
    return issueChallenge(c, row);
  });
  app.post("/api/profiles/links", async (c) => {
    const session = accountOf(c);
    if (!session) return c.json({ error: "unauthorized" }, 401);
    const body = authVerifySchema.parse(await c.req.json());
    const claimed = readMasterNpub(body.npub);
    const proof: AuthProofSubmission = "event" in body
      ? { kind: "event", event: authEventFrom(body.event) }
      : { kind: "signature", signature: signature(body.signature) };
    const accepted = acceptChallenge(c, "link", claimed, body.challengeId, proof);
    if (accepted instanceof Response) return accepted;
    try {
      const link = accounts.linkProfile({
        masterPubkey: session.pubkey,
        profileNpub: claimed,
        profilePubkey: accepted.pubkey,
        linkedAt: accepted.at,
      });
      return c.json(linkView(link, session.pubkey));
    } catch (error) {
      if (error instanceof ProfileLinkTaken) return c.json({ error: "already_linked" }, 409);
      throw error;
    }
  });
  app.delete("/api/profiles/links/:npub", (c) => {
    const session = accountOf(c);
    if (!session) return c.json({ error: "unauthorized" }, 401);
    const claimed = readMasterNpub(c.req.param("npub"));
    const result = accounts.unlinkProfile(session.pubkey, claimed);
    switch (result) {
      case "removed":
        return c.json({ removed: true });
      case "master":
        return c.json({ error: "master_identity" }, 409);
      case "missing":
        return c.json({ error: "not_found" }, 404);
      default: {
        const unreachable: never = result;
        return unreachable;
      }
    }
  });
  app.get("/api/profiles", (c) => c.json(visibleProfiles().map((item) => profileJson(item, options.dataDir, queuedOrSigned(item)))));
  mountProfileRoutes(app, {
    dataDir: options.dataDir,
    profilesPath,
    profile,
    store,
    now,
    notify,
    allowProfileNpub: (c, raw) => {
      if (tenancy !== "on") return;
      const session = accountOf(c);
      if (!session) return;
      let candidate: Npub;
      try {
        candidate = readMasterNpub(raw);
      } catch {
        return;
      }
      if (!accounts.listLinks(session.pubkey).some((link) => link.profileNpub === candidate)) {
        throw new InputError("npub", "Link this npub to the account before saving it.");
      }
    },
  });
  app.get("/api/items", (c) => {
    const profileId = c.req.query("profileId");
    if (profileId) return c.json(store.list(profile(profileId).id).map(itemView));
    if (!allowedPubkeys()) return c.json(store.list(undefined).map(itemView));
    return c.json(visibleProfiles().flatMap((item) => store.list(item.id)).map(itemView));
  });
  app.get("/api/research", (c) => {
    const profileId = c.req.query("profileId");
    if (profileId) return c.json(research.list(profile(profileId).id));
    if (!allowedPubkeys()) return c.json(research.list(undefined));
    return c.json(visibleProfiles().flatMap((item) => research.list(item.id)));
  });
  app.post("/api/research/:id/remix", (c) => {
    const id = researchId(c.req.param("id"));
    const current = research.get(id);
    profile(current.profileId);
    const next = research.markRemixed(id, now());
    notify();
    return c.json(next);
  });
  app.get("/api/performance", async (c) => {
    const profileId = c.req.query("profileId");
    if (!profileId) throw new InputError("profileId", "Choose a profile.");
    const owner = profile(profileId);
    const report = await scanPerformance({
      pubkey: owner.pubkey,
      relays: owner.relays.configured,
      now: now(),
    });
    const cadence = cadenceOf(owner);
    return c.json({
      ...report,
      hint: hourHintText({
        notes: report.notes,
        timezone: cadence?.timezone ?? "UTC",
        preferredHours: cadence ? cadence.preferredHours : null,
      }),
    });
  });
  app.get("/api/profile-lookup", async (c) => {
    const profileId = c.req.query("profileId");
    const rawNpub = c.req.query("npub");
    if (!profileId) throw new InputError("profileId", "Choose a profile.");
    const owner = profile(profileId);
    const subject = lookupSubject(rawNpub ?? "");
    const lookedUpAt = now();
    const window = lookupWindow(parseLookupRange(c.req.query("range")), lookedUpAt);
    const report = await lookupProfile({
      npub: subject.npub,
      pubkey: subject.pubkey,
      relays: owner.relays.configured,
      now: lookedUpAt,
      limit: parseLookupLimit(c.req.query("limit")),
      since: window.since,
      until: window.until,
    });
    return c.json(report);
  });
  app.get("/api/dashboard", async (c) => {
    const profileId = c.req.query("profileId");
    if (!profileId) throw new InputError("profileId", "Choose a profile.");
    const owner = profile(profileId);
    const timeframe = parseTimeframe(c.req.query("timeframe"));
    const cadence = cadenceOf(owner);
    const report = await loadDashboard({
      profileId: owner.id,
      npub: owner.npub,
      pubkey: owner.pubkey,
      relays: owner.relays.configured,
      relayCount: owner.relays.configured.length,
      timeframe,
      now: now(),
      timeZone: cadence?.timezone ?? "UTC",
      preferredHours: cadence ? cadence.preferredHours : [],
      queue: store.list(owner.id).map(queueFact),
      snapshots: research,
    });
    return c.json(report);
  });
  app.post("/api/suggestions", async (c) => {
    const body = suggestionSchema.parse(await c.req.json());
    const owner = profile(body.profileId);
    const item = store.suggest({
      profile: owner,
      suggesterId: owner.suggesterId,
      draft: parseDraft(body.draft),
      rationale: body.rationale,
      at: now(),
    });
    notify();
    return c.json(itemView(item));
  });
  app.post("/api/drafts", async (c) => {
    const body = manualDraftSchema.parse(await c.req.json());
    const owner = profile(body.profileId);
    const draft = parseDraft(body.draft);
    if (body.id) {
      const current = store.get(suggestionId(body.id));
      if (current.profileId !== owner.id || current.status !== "draft") {
        throw new InputError("id", "That note is not a saved draft.");
      }
      const next = store.transition(current.id, { type: "edit", draft }, now(), owner);
      notify();
      return c.json(itemView(next));
    }
    const saved = store.saveManualDraft({ profile: owner, draft, at: now() });
    notify();
    return c.json(itemView(saved));
  });
  app.post("/api/compose", async (c) => {
    const body = composeSchema.parse(await c.req.json());
    const owner = profile(body.profileId);
    const approved = store.composeLocal({
      profile: owner,
      draft: parseDraft(body.draft),
      at: now(),
      ...(body.id ? { id: suggestionId(body.id) } : {}),
    });
    notify();
    return c.json(itemView(approved));
  });
  app.post("/api/items/:id/edit", async (c) => {
    const body = editSchema.parse(await c.req.json());
    const current = store.get(suggestionId(c.req.param("id")));
    const owner = profile(current.profileId);
    const next = store.transition(current.id, { type: "edit", draft: parseDraft(body.draft) }, now(), owner);
    notify();
    return c.json(itemView(next));
  });
  app.post("/api/items/:id/accept", (c) => {
    const current = store.get(suggestionId(c.req.param("id")));
    const next = store.transition(current.id, { type: "accept" }, now(), profile(current.profileId));
    notify();
    return c.json(itemView(next));
  });
  app.post("/api/items/:id/approve", (c) => {
    const current = store.get(suggestionId(c.req.param("id")));
    const next = store.transition(current.id, { type: "approve" }, now(), profile(current.profileId));
    notify();
    return c.json(itemView(next));
  });
  app.post("/api/items/:id/reject", async (c) => {
    const body = rejectSchema.parse(await c.req.json());
    const current = store.get(suggestionId(c.req.param("id")));
    const next = store.transition(current.id, { type: "reject", reason: body.reason }, now(), profile(current.profileId));
    notify();
    return c.json(itemView(next));
  });
  app.post("/api/items/:id/reschedule", async (c) => {
    const body = rescheduleSchema.parse(await c.req.json());
    const current = store.get(suggestionId(c.req.param("id")));
    if (current.status !== "draft" && current.status !== "suggestion" && current.status !== "approved") {
      return c.json(
        { error: "A signed event is frozen. Discard it and sign again to choose a new time." },
        409,
      );
    }
    const next = store.transition(
      current.id,
      { type: "edit", draft: parseDraft(shiftDraft(current, body.fireAt)) },
      now(),
      profile(current.profileId),
    );
    notify();
    return c.json(itemView(next));
  });
  app.post("/api/items/:id/discard", async (c) => {
    const body = discardSchema.parse(await c.req.json());
    const current = store.get(suggestionId(c.req.param("id")));
    const next = store.transition(current.id, { type: "discard", reason: body.reason }, now(), profile(current.profileId));
    notify();
    return c.json(itemView(next));
  });
  app.post("/api/context", async (c) => {
    const body = contextSchema.parse(await c.req.json());
    const owner = profile(body.profileId);
    const context = await contextFor({ profiles: profiles(), store, now }, owner, body.ref);
    return c.json({ context });
  });
  app.post("/api/sign/nip07/next", async (c) => {
    const body = signNextSchema.parse(await c.req.json());
    const owner = profile(body.profileId);
    const only = body.itemIds ? new Set(body.itemIds) : null;
    let cursor = cursors.get(owner.id);
    if (!cursor || cursor.profileId !== owner.id) cursor = blankCursor(owner.id);
    if (cursor.current && only && !only.has(cursor.current.itemId)) cursor.current = null;
    if (cursor.current) {
      cursors.set(owner.id, cursor);
      return c.json({ done: false, itemId: cursor.current.itemId, unsigned: cursor.current.unsigned });
    }
    for (const item of store.list(owner.id)) {
      if (item.status !== "approved") continue;
      if (only && !only.has(item.id)) continue;
      const signedSoFar = cursor.pending.get(item.id) ?? [];
      const unsigned = nextUnsigned({ item, profile: owner, signedSoFar, now: now() });
      if (!unsigned) continue;
      cursor.current = { itemId: item.id, unsigned };
      cursors.set(owner.id, cursor);
      return c.json({ done: false, itemId: item.id, unsigned });
    }
    cursors.set(owner.id, cursor);
    return c.json({ done: true });
  });
  app.post("/api/sign/nip07/submit", async (c) => {
    const body = signSubmitSchema.parse(await c.req.json());
    const current = store.get(suggestionId(body.itemId));
    if (current.status !== "approved") throw new Error("only an approved item can be signed");
    const owner = profile(current.profileId);
    const cursor = cursors.get(owner.id) ?? blankCursor(owner.id);
    if (!cursor.current || cursor.current.itemId !== current.id) throw new Error("that event is not waiting for a signature");
    const signed = acceptSigned(cursor.current.unsigned, body.event, owner.pubkey);
    const signedSoFar = [...(cursor.pending.get(current.id) ?? []), signed];
    const more = nextUnsigned({ item: current, profile: owner, signedSoFar, now: now() });
    if (more) {
      cursor.pending.set(current.id, signedSoFar);
      cursor.current = { itemId: current.id, unsigned: more };
      cursors.set(owner.id, cursor);
      notify();
      return c.json({ done: false, itemId: current.id, unsigned: more });
    }
    const [first, ...rest] = signedSoFar;
    if (!first) throw new Error("nothing was signed");
    store.transition(current.id, { type: "sign", events: [first, ...rest] }, now());
    const queued = store.transition(current.id, { type: "enqueue" }, now());
    cursor.pending.delete(current.id);
    cursor.current = null;
    cursors.set(owner.id, cursor);
    notify();
    return c.json({ done: true, item: itemView(queued) });
  });
  app.post("/api/sign/nip46", async (c) => {
    const body = profileActionSchema.parse(await c.req.json());
    const owner = profile(body.profileId);
    if (owner.signer.kind !== "nip46") throw new Error("pair a bunker before signing this way");
    const signer = await connectBunker({
      bunkerUri: owner.signer.bunkerUri,
      userPubkey: owner.pubkey,
      sessionDir: join(options.dataDir, "nip46"),
      now,
      session: sessionOptions,
    });
    const signed = [];
    for (const item of store.list(owner.id)) {
      if (item.status !== "approved") continue;
      const { signApproved } = await import("../signers/batch.ts");
      const work = await signApproved({
        signer,
        item,
        now: now(),
        maxAheadSeconds: signAheadSeconds(),
        relayHint: owner.relays.configured[0],
      });
      store.transition(item.id, { type: "sign", events: [...work.events] }, now());
      signed.push(store.transition(item.id, { type: "enqueue" }, now()));
    }
    notify();
    return c.json({ status: "signed", count: signed.length, items: signed.map(itemView) });
  });
  app.get("/api/nip46", (c) => {
    const id = c.req.query("profileId");
    if (!id) return c.json({ error: "profileId is required" }, 400);
    const owner = profile(id);
    const session = loadOrCreateSession(join(options.dataDir, "nip46"), sessionOptions);
    const relays = owner.relays.configured;
    if (relays.length === 0) throw new InputError("relays", "add a relay before pairing");
    const pending = connectSecrets.get(owner.id);
    const secret = pending?.secret ?? pairingSecret();
    connectSecrets.set(owner.id, { secret, relays });
    const connectUri = buildNostrConnectUri({
      clientPubkey: session.pubkey,
      relays,
      secret,
    });
    const shown = publicSigner(owner);
    const bunkerUri = shown.signer.kind === "nip46" ? shown.signer.bunkerUri : "";
    const paired = owner.signer.kind === "nip46" && owner.signer.bunkerUri.trim().length > 0;
    return c.json({
      paired,
      bunkerUri,
      connectUri,
      request: paired ? "paired" : "idle",
    });
  });
  app.post("/api/nip46/await", async (c) => {
    const body = profileActionSchema.parse(await c.req.json());
    const owner = profile(body.profileId);
    const pending = connectSecrets.get(owner.id);
    if (!pending) throw new Error("open the pairing QR first");
    if (pending.relays.length === 0) throw new InputError("relays", "add a relay before pairing");
    const paired = await pairFromNostrConnect({
      userPubkey: owner.pubkey,
      sessionDir: join(options.dataDir, "nip46"),
      relays: pending.relays,
      secret: pending.secret,
      now,
      session: sessionOptions,
    });
    setProfileSigner(profilesPath, owner.id, { kind: "nip46", bunker_uri: paired.bunkerUri });
    connectSecrets.delete(owner.id);
    notify();
    return c.json({ paired: true, request: "paired" });
  });
  app.post("/api/nip46/pair", async (c) => {
    const raw = await c.req.text();
    if (containsPrivateKey(raw)) assertValueHasNoPrivateKey(raw);
    const body = bunkerSchema.parse(JSON.parse(raw));
    assertValueHasNoPrivateKey(body);
    const owner = profile(body.profileId);
    await connectBunker({
      bunkerUri: body.bunkerUri,
      userPubkey: owner.pubkey,
      sessionDir: join(options.dataDir, "nip46"),
      now,
      session: sessionOptions,
    });
    setProfileSigner(profilesPath, owner.id, { kind: "nip46", bunker_uri: body.bunkerUri });
    connectSecrets.delete(owner.id);
    notify();
    return c.json({ paired: true, request: "paired" });
  });
  app.post("/api/nip46/disconnect", async (c) => {
    const body = profileActionSchema.parse(await c.req.json());
    const owner = profile(body.profileId);
    wipeSession(join(options.dataDir, "nip46"), sessionOptions);
    if (owner.signer.kind === "nip46") setProfileSigner(profilesPath, owner.id, { kind: "nip07" });
    connectSecrets.delete(owner.id);
    notify();
    return c.json({ paired: false, request: "disconnected" });
  });
  app.get("/api/media/config", (c) => c.json({ uploadConfigured: mediaUploadConfigured() }));
  app.post("/api/media", async (c) => {
    const body = await c.req.parseBody();
    const file = body.file;
    if (!(file instanceof File)) return c.json({ error: "file is required" }, 400);
    if (!file.type.startsWith("image/") && !file.type.startsWith("video/")) {
      return c.json({ error: "only image or video files can be attached" }, 400);
    }
    if (file.size > 40 * 1024 * 1024) return c.json({ error: "media must be 40MB or smaller" }, 400);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const uploaded = await uploadMediaFile({
      bytes,
      contentType: file.type || "application/octet-stream",
      filename: file.name || "upload",
    });
    return c.json(uploaded);
  });
  app.post("/api/publish", async (c) => {
    const summary = await publishDue({
      store,
      profiles: profiles(),
      transport: { publish: publishToRelay },
      now,
      windowSeconds: Number(process.env.NOSTR_SCHEDULER_CATCH_UP_SECONDS ?? 15 * 60),
    });
    notify();
    return c.json(summary);
  });
  app.get("/api/log", (c) => {
    const allowedIds = allowedPubkeys() ? new Set(visibleProfiles().map((item) => item.id)) : undefined;
    const rows = store
      .list()
      .filter((item) => (item.status === "sent" || item.status === "failed") && (!allowedIds || allowedIds.has(item.profileId)))
      .map(itemView);
    return c.json(rows);
  });

  if (options.staticDir && existsSync(options.staticDir)) {
    app.use("/*", serveStatic({ root: options.staticDir }));
    app.get("*", serveStatic({ path: join(options.staticDir, "index.html") }));
  }
  return {
    app,
    store,
    research,
    close: () => {
      team.close();
      research.close();
      store.close();
      accounts.close();
    },
    notify,
  };
}

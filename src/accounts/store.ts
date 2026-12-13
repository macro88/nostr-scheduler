import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ChallengePurpose } from "../auth/challenge.ts";
import type { BillingStatus, LightningInvoice } from "../billing/types.ts";
import { pubkeyFromNpub } from "../domain/bech32.ts";
import { hexPubkey, npub, unixSeconds, type HexPubkey, type Npub, type UnixSeconds } from "../domain/brand.ts";
import { tenantId, type TenancyMode, type TenantId } from "../domain/tenant.ts";
import {
  botId,
  botIdFromToken,
  botTokenMatches,
  hashBotToken,
  mintBotSecret,
  type BotId,
  type BotScope,
  type BotView,
  type MintedBot,
} from "./bots.ts";

export type { BillingStatus } from "../billing/types.ts";

export type AccountRow = {
  tenantId: TenantId;
  masterNpub: Npub;
  masterPubkey: HexPubkey;
  createdAt: UnixSeconds;
  billingStatus: BillingStatus;
};

export type ChallengeRow = {
  id: string;
  npub: Npub;
  nonce: string;
  domain: string;
  createdAt: UnixSeconds;
  usedAt: UnixSeconds | null;
  purpose: ChallengePurpose;
};

export type ProfileLink = {
  tenantId: TenantId;
  masterPubkey: HexPubkey;
  profileNpub: Npub;
  profilePubkey: HexPubkey;
  linkedAt: UnixSeconds;
};

export class ProfileLinkTaken extends Error {
  readonly code = "already_linked" as const;

  constructor() {
    super("already_linked");
    this.name = "ProfileLinkTaken";
  }
}

type AccountSql = {
  tenant_id: string;
  master_npub: string;
  master_pubkey: string;
  created_at: number;
  billing_status: string;
};

type ChallengeSql = {
  id: string;
  npub: string;
  nonce: string;
  domain: string;
  created_at: number;
  used_at: number | null;
  purpose: string;
};

type LinkSql = {
  tenant_id: string;
  master_pubkey: string;
  profile_npub: string;
  profile_pubkey: string;
  linked_at: number;
};

type BotSql = {
  id: string;
  tenant_id: string;
  label: string;
  token_hash: string;
  scopes: string;
  created_at: number;
  revoked_at: number | null;
};

type BotRecord = BotView & { tokenHash: string };

function botScope(value: string): BotScope {
  if (value === "mcp") return value;
  throw new Error("bot scope is missing");
}

function botFrom(row: BotSql): BotRecord {
  return {
    id: botId(row.id),
    tenantId: tenantId(row.tenant_id),
    label: row.label,
    tokenHash: row.token_hash,
    scopes: botScope(row.scopes),
    createdAt: unixSeconds(row.created_at),
    revokedAt: row.revoked_at === null ? null : unixSeconds(row.revoked_at),
  };
}

function botView(row: BotRecord): BotView {
  return {
    id: row.id,
    tenantId: row.tenantId,
    label: row.label,
    scopes: row.scopes,
    createdAt: row.createdAt,
    revokedAt: row.revokedAt,
  };
}

function billingStatus(value: string): BillingStatus {
  if (value === "active" || value === "unpaid") return value;
  throw new Error("billing status is missing");
}

function accountFrom(row: AccountSql): AccountRow {
  return {
    tenantId: tenantId(row.tenant_id),
    masterNpub: npub(row.master_npub),
    masterPubkey: hexPubkey(row.master_pubkey),
    createdAt: unixSeconds(row.created_at),
    billingStatus: billingStatus(row.billing_status),
  };
}

function challengePurpose(value: string): ChallengePurpose {
  if (value === "login" || value === "link") return value;
  throw new Error("challenge purpose is missing");
}

function challengeFrom(row: ChallengeSql): ChallengeRow {
  return {
    id: row.id,
    npub: npub(row.npub),
    nonce: row.nonce,
    domain: row.domain,
    createdAt: unixSeconds(row.created_at),
    usedAt: row.used_at === null ? null : unixSeconds(row.used_at),
    purpose: challengePurpose(row.purpose),
  };
}

function linkFrom(row: LinkSql): ProfileLink {
  const profileNpub = npub(row.profile_npub);
  const profilePubkey = hexPubkey(row.profile_pubkey);
  if (pubkeyFromNpub(profileNpub) !== profilePubkey) throw new Error("profile npub does not match pubkey");
  return {
    tenantId: tenantId(row.tenant_id),
    masterPubkey: hexPubkey(row.master_pubkey),
    profileNpub,
    profilePubkey,
    linkedAt: unixSeconds(row.linked_at),
  };
}

function isUniqueConstraint(error: unknown): boolean {
  return error instanceof Error && error.message.includes("UNIQUE");
}

function tenantFor(tenancy: TenancyMode, pubkey: HexPubkey): TenantId {
  switch (tenancy) {
    case "off":
      return tenantId("local");
    case "on":
      return tenantId(`k${pubkey.slice(0, 32)}`);
    default: {
      const unreachable: never = tenancy;
      return unreachable;
    }
  }
}

export class AccountStore {
  private readonly db: DatabaseSync;
  private readonly tenancy: TenancyMode;

  constructor(dataDir: string, tenancy: TenancyMode) {
    const dir = resolve(dataDir);
    mkdirSync(dir, { recursive: true });
    this.tenancy = tenancy;
    this.db = new DatabaseSync(join(dir, "accounts.sqlite"));
    this.db.exec("PRAGMA busy_timeout = 3000");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS accounts (
        master_pubkey TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        master_npub TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        billing_status TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS challenges (
        id TEXT PRIMARY KEY,
        npub TEXT NOT NULL,
        nonce TEXT NOT NULL,
        domain TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        used_at INTEGER,
        purpose TEXT NOT NULL DEFAULT 'login'
      );
      CREATE TABLE IF NOT EXISTS profile_links (
        profile_pubkey TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        master_pubkey TEXT NOT NULL,
        profile_npub TEXT NOT NULL,
        linked_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS profile_links_by_master ON profile_links (master_pubkey);
      CREATE TABLE IF NOT EXISTS bots (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        label TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        scopes TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        revoked_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS invoices (
        master_pubkey TEXT PRIMARY KEY,
        payment_hash TEXT NOT NULL,
        payment_request TEXT NOT NULL,
        checking_id TEXT NOT NULL
      );
    `);
    const columns = this.db.prepare("PRAGMA table_info(challenges)").all() as { name: string }[];
    if (!columns.some((column) => column.name === "purpose")) {
      this.db.exec("ALTER TABLE challenges ADD COLUMN purpose TEXT NOT NULL DEFAULT 'login'");
    }
  }

  close(): void {
    this.db.close();
  }

  upsertAccount(input: { npub: Npub; pubkey: HexPubkey; createdAt: UnixSeconds; billingStatus: BillingStatus }): AccountRow {
    const tenant = tenantFor(this.tenancy, input.pubkey);
    this.db
      .prepare(
        `INSERT INTO accounts (master_pubkey, tenant_id, master_npub, created_at, billing_status)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(master_pubkey) DO NOTHING`,
      )
      .run(input.pubkey, tenant, input.npub, input.createdAt, input.billingStatus);
    const row = this.readAccount(input.pubkey);
    if (!row) throw new Error("account was not stored");
    this.ensureMasterLink(row);
    return row;
  }

  getByPubkey(pubkey: HexPubkey): AccountRow | null {
    return this.readAccount(pubkey);
  }

  hasActiveAccount(tenant: TenantId): boolean {
    const row = this.db
      .prepare("SELECT 1 AS ok FROM accounts WHERE tenant_id = ? AND billing_status = 'active' LIMIT 1")
      .get(tenant) as { ok: number } | undefined;
    return row !== undefined;
  }

  markActive(pubkey: HexPubkey): AccountRow {
    this.db.prepare("UPDATE accounts SET billing_status = 'active' WHERE master_pubkey = ?").run(pubkey);
    const row = this.readAccount(pubkey);
    if (!row) throw new Error("account was not stored");
    return row;
  }

  saveInvoice(pubkey: HexPubkey, invoice: LightningInvoice): void {
    this.db
      .prepare(
        `INSERT INTO invoices (master_pubkey, payment_hash, payment_request, checking_id)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(master_pubkey) DO UPDATE SET
           payment_hash = excluded.payment_hash,
           payment_request = excluded.payment_request,
           checking_id = excluded.checking_id`,
      )
      .run(pubkey, invoice.paymentHash, invoice.paymentRequest, invoice.checkingId);
  }

  invoiceFor(pubkey: HexPubkey): LightningInvoice | null {
    const row = this.db
      .prepare("SELECT payment_hash, payment_request, checking_id FROM invoices WHERE master_pubkey = ?")
      .get(pubkey) as { payment_hash: string; payment_request: string; checking_id: string } | undefined;
    if (!row) return null;
    return { paymentHash: row.payment_hash, paymentRequest: row.payment_request, checkingId: row.checking_id };
  }

  insertChallenge(input: { npub: Npub; domain: string; createdAt: UnixSeconds; purpose?: ChallengePurpose }): ChallengeRow {
    const id = randomBytes(16).toString("hex");
    const nonce = randomBytes(16).toString("hex");
    const purpose = input.purpose ?? "login";
    this.db
      .prepare(
        "INSERT INTO challenges (id, npub, nonce, domain, created_at, used_at, purpose) VALUES (?, ?, ?, ?, ?, NULL, ?)",
      )
      .run(id, input.npub, nonce, input.domain, input.createdAt, purpose);
    const row = this.getChallenge(id);
    if (!row) throw new Error("challenge was not stored");
    return row;
  }

  getChallenge(id: string): ChallengeRow | null {
    const row = this.db
      .prepare("SELECT id, npub, nonce, domain, created_at, used_at, purpose FROM challenges WHERE id = ?")
      .get(id) as ChallengeSql | undefined;
    return row ? challengeFrom(row) : null;
  }

  listLinks(masterPubkey: HexPubkey): ProfileLink[] {
    const account = this.readAccount(masterPubkey);
    if (!account) return [];
    this.ensureMasterLink(account);
    const rows = this.db
      .prepare(
        "SELECT tenant_id, master_pubkey, profile_npub, profile_pubkey, linked_at FROM profile_links WHERE master_pubkey = ?",
      )
      .all(masterPubkey) as LinkSql[];
    const links = rows.map((row) => linkFrom(row));
    if (!links.some((link) => link.profilePubkey === account.masterPubkey)) {
      links.push({
        tenantId: account.tenantId,
        masterPubkey: account.masterPubkey,
        profileNpub: account.masterNpub,
        profilePubkey: account.masterPubkey,
        linkedAt: account.createdAt,
      });
    }
    links.sort((left, right) => {
      const leftMaster = left.profilePubkey === account.masterPubkey ? 0 : 1;
      const rightMaster = right.profilePubkey === account.masterPubkey ? 0 : 1;
      if (leftMaster !== rightMaster) return leftMaster - rightMaster;
      if (left.linkedAt !== right.linkedAt) return left.linkedAt - right.linkedAt;
      if (left.profilePubkey < right.profilePubkey) return -1;
      if (left.profilePubkey > right.profilePubkey) return 1;
      return 0;
    });
    return links;
  }

  linkProfile(input: { masterPubkey: HexPubkey; profileNpub: Npub; profilePubkey: HexPubkey; linkedAt: UnixSeconds }): ProfileLink {
    const account = this.readAccount(input.masterPubkey);
    if (!account) throw new Error("account was not stored");
    if (pubkeyFromNpub(input.profileNpub) !== input.profilePubkey) throw new Error("profile npub does not match pubkey");
    return this.transaction(() => {
      const existing = this.readLink(input.profilePubkey);
      if (existing) {
        if (existing.masterPubkey === account.masterPubkey && existing.tenantId === account.tenantId) return existing;
        throw new ProfileLinkTaken();
      }
      try {
        this.insertLink({
          tenantId: account.tenantId,
          masterPubkey: account.masterPubkey,
          profileNpub: input.profileNpub,
          profilePubkey: input.profilePubkey,
          linkedAt: input.linkedAt,
        });
      } catch (error) {
        if (!isUniqueConstraint(error)) throw error;
        const winner = this.readLink(input.profilePubkey);
        if (winner && winner.masterPubkey === account.masterPubkey && winner.tenantId === account.tenantId) return winner;
        throw new ProfileLinkTaken();
      }
      const row = this.readLink(input.profilePubkey);
      if (!row) throw new Error("profile link was not stored");
      return row;
    });
  }

  unlinkProfile(masterPubkey: HexPubkey, profileNpub: Npub): "removed" | "missing" | "master" {
    const account = this.readAccount(masterPubkey);
    if (!account) return "missing";
    const pubkey = pubkeyFromNpub(profileNpub);
    if (pubkey === account.masterPubkey) return "master";
    const existing = this.readLink(pubkey);
    if (!existing || existing.masterPubkey !== account.masterPubkey) return "missing";
    const result = this.db.prepare("DELETE FROM profile_links WHERE profile_pubkey = ? AND master_pubkey = ?").run(pubkey, account.masterPubkey);
    return Number(result.changes) === 1 ? "removed" : "missing";
  }

  markUsed(id: string, at: UnixSeconds): boolean {
    const result = this.db.prepare("UPDATE challenges SET used_at = ? WHERE id = ? AND used_at IS NULL").run(at, id);
    return Number(result.changes) === 1;
  }

  mintBot(input: { tenantId: TenantId; label: string; createdAt: UnixSeconds }): MintedBot {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const minted = mintBotSecret();
      const tokenHash = hashBotToken(minted.token);
      try {
        this.db
          .prepare(
            "INSERT INTO bots (id, tenant_id, label, token_hash, scopes, created_at, revoked_at) VALUES (?, ?, ?, ?, 'mcp', ?, NULL)",
          )
          .run(minted.id, input.tenantId, input.label, tokenHash, input.createdAt);
        return { id: minted.id, label: input.label, token: minted.token };
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (attempt === 1 || !message.includes("UNIQUE")) throw error;
      }
    }
    throw new Error("bot was not stored");
  }

  listBots(tenant: TenantId): BotView[] {
    const rows = this.db
      .prepare(
        "SELECT id, tenant_id, label, token_hash, scopes, created_at, revoked_at FROM bots WHERE tenant_id = ? ORDER BY created_at DESC, id ASC",
      )
      .all(tenant) as BotSql[];
    return rows.map((row) => botView(botFrom(row)));
  }

  revokeBot(tenant: TenantId, rawId: string, at: UnixSeconds): BotView | null {
    let id: BotId;
    try {
      id = botId(rawId);
    } catch {
      return null;
    }
    const existing = this.readBot(id);
    if (!existing || existing.tenantId !== tenant) return null;
    if (existing.revokedAt === null) {
      this.db.prepare("UPDATE bots SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(at, id);
      return { ...botView(existing), revokedAt: at };
    }
    return botView(existing);
  }

  authenticateBot(token: string): BotView | null {
    const id = botIdFromToken(token);
    if (!id) return null;
    const row = this.readBot(id);
    if (!row || row.revokedAt !== null || row.scopes !== "mcp") return null;
    if (!botTokenMatches(token, row.tokenHash)) return null;
    return botView(row);
  }

  private readAccount(pubkey: string): AccountRow | null {
    const row = this.db
      .prepare(
        "SELECT tenant_id, master_npub, master_pubkey, created_at, billing_status FROM accounts WHERE master_pubkey = ?",
      )
      .get(pubkey) as AccountSql | undefined;
    if (!row) return null;
    if (pubkeyFromNpub(npub(row.master_npub)) !== row.master_pubkey) throw new Error("account npub does not match pubkey");
    return accountFrom(row);
  }

  private ensureMasterLink(account: AccountRow): void {
    this.db
      .prepare(
        `INSERT INTO profile_links (profile_pubkey, tenant_id, master_pubkey, profile_npub, linked_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(profile_pubkey) DO UPDATE SET
           tenant_id = excluded.tenant_id,
           master_pubkey = excluded.master_pubkey,
           profile_npub = excluded.profile_npub
         WHERE profile_links.master_pubkey != excluded.master_pubkey`,
      )
      .run(account.masterPubkey, account.tenantId, account.masterPubkey, account.masterNpub, account.createdAt);
  }

  private insertLink(link: ProfileLink): void {
    this.db
      .prepare(
        "INSERT INTO profile_links (profile_pubkey, tenant_id, master_pubkey, profile_npub, linked_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(link.profilePubkey, link.tenantId, link.masterPubkey, link.profileNpub, link.linkedAt);
  }

  private readLink(pubkey: string): ProfileLink | null {
    const row = this.db
      .prepare(
        "SELECT tenant_id, master_pubkey, profile_npub, profile_pubkey, linked_at FROM profile_links WHERE profile_pubkey = ?",
      )
      .get(pubkey) as LinkSql | undefined;
    return row ? linkFrom(row) : null;
  }

  private transaction<T>(body: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = body();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private readBot(id: BotId): BotRecord | null {
    const row = this.db
      .prepare("SELECT id, tenant_id, label, token_hash, scopes, created_at, revoked_at FROM bots WHERE id = ?")
      .get(id) as BotSql | undefined;
    return row ? botFrom(row) : null;
  }
}

import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { InputError, type Brand, type UnixSeconds } from "../domain/brand.ts";
import { tenantId, type TenancyMode, type TenantId } from "../domain/tenant.ts";

export type BotScope = "mcp";

export type BotId = Brand<string, "BotId">;

export type BotView = {
  id: BotId;
  tenantId: TenantId;
  label: string;
  scopes: BotScope;
  createdAt: UnixSeconds;
  revokedAt: UnixSeconds | null;
};

export type MintedBot = {
  id: BotId;
  label: string;
  token: string;
};

const PUBLIC_ID_LENGTH = 12;
const SECRET_LENGTH = 43;
const KEY_LENGTH = 32;

const BOT_ID = /^bot_[A-Za-z0-9_-]{12}$/;

export function botId(raw: string): BotId {
  if (!BOT_ID.test(raw)) throw new InputError("bot_id", "expected bot_ and 12 url-safe characters");
  return raw as BotId;
}

export function mcpRequiresBearer(
  tenancy: TenancyMode,
  env: { NOSTR_SCHEDULER_MCP_REQUIRE_TOKEN?: string | undefined } = process.env,
): boolean {
  return tenancy === "on" || env.NOSTR_SCHEDULER_MCP_REQUIRE_TOKEN === "1";
}

export function mintBotSecret(): { id: BotId; token: string } {
  const publicId = randomBytes(9).toString("base64url");
  const secret = randomBytes(32).toString("base64url");
  const token = `nsb_${publicId}${secret}`;
  return { id: botId(`bot_${publicId}`), token };
}

export function botIdFromToken(token: string): BotId | null {
  if (!token.startsWith("nsb_")) return null;
  const body = token.slice(4);
  if (body.length !== PUBLIC_ID_LENGTH + SECRET_LENGTH) return null;
  const publicId = body.slice(0, PUBLIC_ID_LENGTH);
  const secret = body.slice(PUBLIC_ID_LENGTH);
  if (!/^[A-Za-z0-9_-]+$/.test(publicId) || !/^[A-Za-z0-9_-]+$/.test(secret)) return null;
  return botId(`bot_${publicId}`);
}

export type BearerRead = { present: false } | { present: true; token: string | null };

export function readBearer(header: string | undefined): BearerRead {
  if (header === undefined) return { present: false };
  const trimmed = header.trim();
  if (trimmed.length === 0) return { present: true, token: null };
  const match = /^Bearer ([A-Za-z0-9_-]+)$/i.exec(trimmed);
  const token = match?.[1];
  if (!token || botIdFromToken(token) === null) return { present: true, token: null };
  return { present: true, token };
}

export function hashBotToken(token: string, salt = randomBytes(16)): string {
  const hash = scryptSync(token, salt, KEY_LENGTH);
  return `scrypt$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

export function botTokenMatches(token: string, stored: string): boolean {
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt" || !parts[1] || !parts[2]) return false;
  const salt = Buffer.from(parts[1], "base64url");
  const expected = Buffer.from(parts[2], "base64url");
  if (salt.length === 0 || expected.length !== KEY_LENGTH) return false;
  const actual = scryptSync(token, salt, KEY_LENGTH);
  return timingSafeEqual(actual, expected);
}

export function localTenant(): TenantId {
  return tenantId("local");
}

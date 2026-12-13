import { InputError, type Brand } from "./brand.ts";

export type TenantId = Brand<string, "TenantId">;

const TENANT_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function isTenantId(raw: string): raw is TenantId {
  return TENANT_ID.test(raw);
}

export function tenantId(raw: string): TenantId {
  if (!isTenantId(raw)) {
    throw new InputError(
      "tenant_id",
      "start with a letter or digit, then use lowercase letters, digits, underscores, or hyphens, up to 64 characters",
    );
  }
  return raw;
}

export type TenancyMode = "off" | "on";

export function tenancyMode(env: { NOSTR_SCHEDULER_TENANCY?: string | undefined } = process.env): TenancyMode {
  return env.NOSTR_SCHEDULER_TENANCY === "on" ? "on" : "off";
}

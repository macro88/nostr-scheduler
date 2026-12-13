import { lnbitsBilling } from "./lnbits.ts";
import { nullBilling, type LightningBilling } from "./types.ts";

export const DEFAULT_PRICE_SATS = 2100;

export type BillingSetup = {
  enforced: boolean;
  priceSats: number;
  adapter: LightningBilling;
};

type BillingEnv = {
  NOSTR_SCHEDULER_LNBITS_URL?: string | undefined;
  NOSTR_SCHEDULER_LNBITS_ADMIN_KEY?: string | undefined;
  NOSTR_SCHEDULER_PRICE_SATS?: string | undefined;
};

export function defaultBilling(): BillingSetup {
  return { enforced: false, priceSats: DEFAULT_PRICE_SATS, adapter: nullBilling };
}

export function readPriceSats(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_PRICE_SATS;
  const text = raw.trim();
  if (!/^[1-9][0-9]*$/.test(text)) throw new Error("NOSTR_SCHEDULER_PRICE_SATS must be a positive integer");
  const value = Number(text);
  if (!Number.isSafeInteger(value)) throw new Error("NOSTR_SCHEDULER_PRICE_SATS must be a positive integer");
  return value;
}

function readLnbitsUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("NOSTR_SCHEDULER_LNBITS_URL is not a URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("NOSTR_SCHEDULER_LNBITS_URL must be http or https");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("NOSTR_SCHEDULER_LNBITS_URL must not include a username or password");
  }
  parsed.hash = "";
  parsed.search = "";
  return parsed.toString().replace(/\/$/, "");
}

export function billingFromEnv(env: BillingEnv = process.env): BillingSetup {
  const priceSats = readPriceSats(env.NOSTR_SCHEDULER_PRICE_SATS);
  const url = env.NOSTR_SCHEDULER_LNBITS_URL?.trim() ?? "";
  const apiKey = env.NOSTR_SCHEDULER_LNBITS_ADMIN_KEY?.trim() ?? "";
  if (url === "" && apiKey === "") return { enforced: false, priceSats, adapter: nullBilling };
  if (url === "" || apiKey === "") {
    throw new Error("Set both NOSTR_SCHEDULER_LNBITS_URL and NOSTR_SCHEDULER_LNBITS_ADMIN_KEY");
  }
  return { enforced: true, priceSats, adapter: lnbitsBilling({ url: readLnbitsUrl(url), apiKey }) };
}

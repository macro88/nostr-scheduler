import { randomBytes } from "node:crypto";
import { InputError, relayUrl, type Npub, type RelayUrl, type UnixSeconds } from "../domain/brand.ts";
import { assertRelayAllowed } from "../domain/relays.ts";

export const LOGIN_CONNECT_TTL_SECONDS = 5 * 60;

const DEFAULT_LOGIN_CONNECT_RELAYS = ["wss://relay.damus.io", "wss://nos.lol"] as const;

export type LoginConnectPending = {
  readonly id: string;
  readonly secret: string;
  readonly relays: readonly RelayUrl[];
  readonly createdAt: UnixSeconds;
  readonly npub?: Npub;
};

export function loginConnectId(): string {
  return randomBytes(16).toString("hex");
}

export function loginConnectExpired(createdAt: number, at: number): boolean {
  return at >= createdAt + LOGIN_CONNECT_TTL_SECONDS;
}

export function loginConnectRelays(env: NodeJS.ProcessEnv = process.env): RelayUrl[] {
  const raw = env.NOSTR_SCHEDULER_CONNECT_RELAYS?.trim() ?? "";
  const values = raw === "" ? [...DEFAULT_LOGIN_CONNECT_RELAYS] : raw.split(",").map((item) => item.trim()).filter((item) => item !== "");
  if (values.length === 0) throw new InputError("relays", "Add a relay for Nostr Connect.");
  const relays = values.map((value) => relayUrl(value));
  for (const url of relays) assertRelayAllowed(url, env);
  return relays;
}

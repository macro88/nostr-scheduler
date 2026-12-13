import { acceptedSignerIdentity, browserSignerForClick, permissionDenied, runBrowserSign } from "./browser-signer";
import type { Unsigned } from "./nostr";

export type ProfileRelay = {
  url: string;
  publish: boolean;
  flagged: boolean;
  public: boolean;
};

export type Profile = {
  id: string;
  label: string;
  pubkey: string;
  npub?: string;
  signer: { kind: string; bunkerUri?: string; bindHost?: string; platform?: string };
  criteriaPath?: string | null;
  criteriaExists?: boolean;
  criteriaState?: "absent" | "ready" | "invalid";
  readNip65?: boolean;
  allowPublicRelays?: boolean;
  relays?: ProfileRelay[];
  queuedOrSigned?: number;
};

export type ResearchOutlier = {
  kind: "outlier";
  id: string;
  profileId: string;
  authorPubkey: string;
  eventId: string;
  content: string;
  multiplier: number;
  baseline: number;
  signals: { replies: number; reposts: number; reactions: number; zaps: number };
  createdAt: number;
  scannedAt: number;
};

export type Item = {
  id: string;
  profileId: string;
  status: string;
  fireAt: number[];
  preview: string;
  rationale?: string;
  createdAt?: number;
  reason?: string;
  draft?: {
    type: string;
    content?: string;
    proposedFireAt?: number;
    segments?: { content: string; proposedFireAt: number }[];
    target?: { eventId: string; rootId: string; pubkey: string; relayHint?: string };
    parent?: { at: number; content: string };
  };
  events?: { id: string; content: string; created_at: number; tags: string[][] }[];
  results?: { relay: string; accepted: boolean; message: string }[];
  lateBySeconds?: number;
};

export type Nip46Info = {
  paired: boolean;
  bunkerUri: string;
  connectUri: string;
  request: string;
};

let token = "";

async function ensureToken(): Promise<void> {
  if (token) return;
  const response = await fetch("/api/session");
  const body = (await response.json()) as { token: string };
  token = body.token;
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  await ensureToken();
  const headers = new Headers(init.headers);
  headers.set("x-csrf-token", token);
  if (init.body) headers.set("content-type", "application/json");
  const response = await fetch(path, { ...init, headers });
  const body = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(body.error ?? "request failed");
  return body;
}

export function setToken(next: string): void {
  token = next;
}

export function resetToken(): void {
  token = "";
}

export function cancelBrowserSign(): void {
  runBrowserSign.cancel();
}

export function signWithBrowser(profileId: string, onStep?: (index: number) => void, itemIds?: string[], expectedPubkey?: string): Promise<number> {
  return runBrowserSign((signal) => signLoaded(profileId, signal, onStep, itemIds, expectedPubkey ?? ""));
}

async function signLoaded(profileId: string, signal: AbortSignal, onStep?: (index: number) => void, itemIds?: string[], expectedPubkey = ""): Promise<number> {
  const provider = await browserSignerForClick({ host: window, signal });
  let count = 0;
  let step = 0;
  for (let guard = 0; guard < 40; guard += 1) {
    if (signal.aborted) throw new Error("signer cancelled");
    const next = await api<{ done: boolean; itemId?: string; unsigned?: Unsigned }>("/api/sign/nip07/next", {
      method: "POST",
      body: JSON.stringify({ profileId, ...(itemIds ? { itemIds } : {}) }),
    });
    if (signal.aborted) throw new Error("signer cancelled");
    if (next.done || !next.unsigned || !next.itemId) return count;
    step += 1;
    onStep?.(step);
    let signed: unknown;
    try {
      signed = await provider.signEvent(next.unsigned);
    } catch (error) {
      if (signal.aborted) throw new Error("signer cancelled");
      if (permissionDenied(error)) throw new Error(`signer permission denied: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
    if (signal.aborted) throw new Error("signer cancelled");
    if (expectedPubkey && !acceptedSignerIdentity(signed, expectedPubkey)) throw new Error("signer identity changed");
    const saved = await api<{ done: boolean }>("/api/sign/nip07/submit", {
      method: "POST",
      body: JSON.stringify({ itemId: next.itemId, event: signed }),
    });
    if (saved.done) count += 1;
  }
  return count;
}

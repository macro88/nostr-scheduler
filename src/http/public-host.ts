import { platformKekIsSet } from "../crypto/envelope.ts";

const LABEL = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)$/;
const HOST_ERROR = "NOSTR_SCHEDULER_PUBLIC_HOST must be a hostname, with an optional port";

export function readPublicHost(raw: string | undefined): string | null {
  const trimmed = raw?.trim().toLowerCase() ?? "";
  if (trimmed === "") return null;
  if (trimmed.includes("://") || trimmed.includes("/") || trimmed.includes("@") || trimmed.includes(" ")) {
    throw new Error(HOST_ERROR);
  }
  const colon = trimmed.lastIndexOf(":");
  let name = trimmed;
  let port = "";
  if (colon > 0 && /^[0-9]{1,5}$/.test(trimmed.slice(colon + 1))) {
    name = trimmed.slice(0, colon);
    port = trimmed.slice(colon + 1);
  }
  if (name.length === 0 || name.length > 253 || name.split(".").some((label) => !LABEL.test(label))) {
    throw new Error(HOST_ERROR);
  }
  if (port !== "") {
    const value = Number(port);
    if (value < 1 || value > 65535) throw new Error(HOST_ERROR);
  }
  if (name === "localhost" || name === "127.0.0.1") {
    throw new Error("NOSTR_SCHEDULER_PUBLIC_HOST must not be a loopback name");
  }
  if (port === "" || port === "443") return name;
  return `${name}:${port}`;
}

export function requestAuthority(host: string): string {
  const trimmed = host.trim().toLowerCase();
  const colon = trimmed.lastIndexOf(":");
  if (colon <= 0 || !/^[0-9]{1,5}$/.test(trimmed.slice(colon + 1))) return trimmed;
  const name = trimmed.slice(0, colon);
  const port = trimmed.slice(colon + 1);
  if (port === "443") return name;
  return `${name}:${port}`;
}

function requestScheme(input: {
  host: string;
  forwardedProto?: string | undefined;
  encrypted: boolean;
  publicHost: string | null;
}): "http" | "https" {
  const forwarded = input.forwardedProto?.split(",")[0]?.trim().toLowerCase();
  if (forwarded === "https" || forwarded === "http") return forwarded;
  if (input.encrypted) return "https";
  if (input.publicHost && requestAuthority(input.host) === input.publicHost) return "https";
  return "http";
}

export function absoluteRequestUrl(input: {
  host: string;
  path: string;
  forwardedProto?: string | undefined;
  encrypted: boolean;
  publicHost: string | null;
}): string {
  const scheme = requestScheme(input);
  const authority = scheme === "https" ? requestAuthority(input.host) : input.host;
  return `${scheme}://${authority}${input.path}`;
}

export function assertPublicHostEnv(env: NodeJS.ProcessEnv = process.env): string | null {
  const host = readPublicHost(env.NOSTR_SCHEDULER_PUBLIC_HOST);
  if (!host) return null;
  if (!platformKekIsSet(env)) throw new Error("NOSTR_SCHEDULER_PUBLIC_HOST requires NOSTR_SCHEDULER_KEK");
  return host;
}

import { randomBytes } from "node:crypto";
import { getCookie, setCookie } from "hono/cookie";
import type { Context, MiddlewareHandler } from "hono";
import { readPublicHost, requestAuthority } from "./public-host.ts";

const COOKIE = "ns_session";
const OPEN_POSTS = new Set([
  "/api/auth/challenge",
  "/api/auth/verify",
  "/api/auth/verify-bunker",
  "/api/auth/connect",
  "/api/auth/connect/await",
  "/api/auth/mock",
]);

export function isLoopbackHost(host: string): boolean {
  const name = host.replace(/^\[|\]$/g, "").split(":")[0] ?? "";
  return name === "127.0.0.1" || name === "localhost" || name === "::1";
}

export function createGuard(
  env: { NOSTR_SCHEDULER_PUBLIC_HOST?: string | undefined } = process.env,
): { sessions: Set<string>; middleware: MiddlewareHandler } {
  const publicHost = readPublicHost(env.NOSTR_SCHEDULER_PUBLIC_HOST);
  const sessions = new Set<string>();
  const middleware: MiddlewareHandler = async (c, next) => {
    const host = c.req.header("host") ?? "";
    const loopback = isLoopbackHost(host);
    if (!loopback && requestAuthority(host) !== publicHost) return c.json({ error: "forbidden host" }, 403);
    const origin = c.req.header("origin");
    if (origin === "null") return c.json({ error: "forbidden origin" }, 403);
    if (origin) {
      let parsed: URL;
      try {
        parsed = new URL(origin);
      } catch {
        return c.json({ error: "forbidden origin" }, 403);
      }
      if (loopback) {
        if (!isLoopbackHost(parsed.host) || parsed.host !== host) return c.json({ error: "forbidden origin" }, 403);
      } else if (parsed.protocol !== "https:" || requestAuthority(parsed.host) !== requestAuthority(host)) {
        return c.json({ error: "forbidden origin" }, 403);
      }
    }
    if (
      c.req.method !== "GET" &&
      c.req.method !== "HEAD" &&
      c.req.path.startsWith("/api/") &&
      !(c.req.method === "POST" && OPEN_POSTS.has(c.req.path))
    ) {
      const cookie = getCookie(c, COOKIE);
      const header = c.req.header("x-csrf-token");
      if (!cookie || !header || cookie !== header || !sessions.has(cookie)) {
        return c.json({ error: "forbidden" }, 403);
      }
    }
    await next();
  };
  return { sessions, middleware };
}

export function readSession(c: Context): string | undefined {
  return getCookie(c, COOKIE);
}

export function issueSession(c: Context, sessions: Set<string>): string {
  let token = getCookie(c, COOKIE);
  if (!token || !sessions.has(token)) token = randomBytes(32).toString("hex");
  sessions.add(token);
  const host = c.req.header("host") ?? "";
  setCookie(c, COOKIE, token, { httpOnly: true, sameSite: "Strict", path: "/", secure: !isLoopbackHost(host) });
  return token;
}

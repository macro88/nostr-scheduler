import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { unixSeconds } from "../src/domain/brand.ts";
import { PrivateKeyInContentError } from "../src/domain/private-key.ts";
import { createApp } from "../src/http/app.ts";
import { MCP_TOOL_NAMES, type Profile } from "../src/domain/types.ts";
import { parseTeamReport, TEAM_LINE_MAX, TEAM_QUIET_SECONDS, TEAM_ROLES, teamView, type TeamReport, type TeamView } from "../src/domain/team.ts";
import { callTool } from "../src/mcp/server.ts";
import { createMockSigner } from "../src/mock-signer/index.ts";
import { loadProfiles } from "../src/profiles/load.ts";
import { ResearchStore } from "../src/research/store.ts";
import { TeamStore } from "../src/team/store.ts";
import { WorkStore } from "../src/work/store.ts";

const now = 1_700_000_000;
const mode = { NOSTR_SCHEDULER_MODE: "test" };

function dataDir(): { dir: string; profile: Profile } {
  const dir = mkdtempSync(join(tmpdir(), "team-"));
  const signer = createMockSigner(mode);
  writeFileSync(
    join(dir, "profiles.yaml"),
    [
      "profiles:",
      "  - id: example",
      "    label: Example",
      `    npub: ${signer.npub}`,
      `    pubkey: ${signer.pubkey}`,
      "    suggester_id: example-suggester",
      "    signer:",
      "      kind: mock",
      "    relays:",
      "      - ws://127.0.0.1:9",
      "    read_nip65: false",
      "",
    ].join("\n"),
  );
  const profile = loadProfiles(join(dir, "profiles.yaml"), mode)[0];
  if (!profile) throw new Error("missing profile");
  return { dir, profile };
}

const scouting = { suggesterId: "example-suggester", role: "scout", state: "working", line: "scanning the watch list" };

function startMcp(dir: string) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const child = spawn(process.execPath, ["src/cli/main.ts", "mcp", "--data", dir], {
    cwd: root,
    env: { ...process.env, ...mode },
    stdio: ["pipe", "pipe", "inherit"],
  });
  type Reply = { id: number; result?: { content: { text: string }[] }; error?: { message: string } };
  const waiting = new Map<number, (message: Reply) => void>();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line) as Reply;
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  let next = 0;
  return {
    call(name: string, args: Record<string, unknown>): Promise<unknown> {
      next += 1;
      const id = next;
      const reply = new Promise<unknown>((resolve, reject) => {
        waiting.set(id, (message) => {
          if (message.error || !message.result?.content[0]) reject(new Error(message.error?.message ?? "empty reply"));
          else resolve(JSON.parse(message.result.content[0].text));
        });
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })}\n`);
      return reply;
    },
    stop(): Promise<void> {
      return new Promise((resolve) => {
        child.once("exit", () => resolve());
        child.stdin.end();
      });
    },
  };
}

function viewOf(reports: readonly TeamReport[]) {
  return teamView({ profileId: "example", suggesterId: "example-suggester", connect: "node main.ts mcp --data /tmp/x", reports, now });
}

function cardOf(view: ReturnType<typeof viewOf>, role: string) {
  const card = view.cards.find((item) => item.role.id === role);
  if (!card) throw new Error(`no card ${role}`);
  return card;
}

describe("team contract", () => {
  test("a working card goes quiet after the quiet window and a done card never does", () => {
    const edge = viewOf([{ role: "scout", state: "working", line: "scanning", at: now - TEAM_QUIET_SECONDS }]);
    expect(cardOf(edge, "scout").quiet).toBe(false);
    const late = viewOf([
      { role: "scout", state: "working", line: "scanning", at: now - TEAM_QUIET_SECONDS - 1 },
      { role: "writer", state: "done", line: "drafted three notes", at: now - 10 * TEAM_QUIET_SECONDS },
    ]);
    expect(cardOf(late, "scout").quiet).toBe(true);
    expect(cardOf(late, "writer").quiet).toBe(false);
  });

  test("status is the newest report and an unreported role has an empty log", () => {
    const view = viewOf([
      { role: "editor", state: "working", line: "checking drafts", at: now - 60 },
      { role: "editor", state: "waiting", line: "two suggestions in Inbox", at: now - 5 },
      { role: "editor", state: "working", line: "reading criteria", at: now - 120 },
    ]);
    expect(cardOf(view, "editor").log.map((report) => report.line)).toEqual([
      "two suggestions in Inbox",
      "checking drafts",
      "reading criteria",
    ]);
    expect(cardOf(view, "director").log).toEqual([]);
    expect(view.cards.map((card) => card.role.id)).toEqual(["director", "scout", "writer", "editor"]);
  });

  test("suggest_post and commands each sit on exactly one role", () => {
    expect(TEAM_ROLES.filter((role) => (role.tools as readonly string[]).includes("suggest_post")).map((role) => role.id)).toEqual(["editor"]);
    expect(TEAM_ROLES.filter((role) => role.commands.length > 0).map((role) => role.id)).toEqual(["scout"]);
  });

  test("research_scan sits on the scout and the scan command stays there", () => {
    const scout = TEAM_ROLES.find((role) => role.id === "scout");
    expect(scout?.tools).toContain("research_scan");
    expect(TEAM_ROLES.filter((role) => (role.tools as readonly string[]).includes("research_scan")).map((role) => role.id)).toEqual(["scout"]);
    expect(scout?.commands).toEqual(["node src/cli/main.ts research scan <profileId> --data <dataDir>"]);
    expect(MCP_TOOL_NAMES).toContain("research_scan");
    expect(MCP_TOOL_NAMES.some((name) => name.includes("sign") || name.includes("publish"))).toBe(false);
  });

  test("every listed tool is a real MCP tool", () => {
    for (const role of TEAM_ROLES) {
      for (const tool of role.tools) expect(MCP_TOOL_NAMES).toContain(tool);
    }
  });

  test("the parser collapses whitespace and refuses a bad report", () => {
    expect(parseTeamReport({ role: "scout", state: "working", line: "  scanning \n  three  authors ", agent: " scout  1 " })).toEqual({
      role: "scout",
      state: "working",
      line: "scanning three authors",
      agent: "scout 1",
    });
    expect(parseTeamReport({ role: "scout", state: "done", line: "ok" })).toEqual({ role: "scout", state: "done", line: "ok" });
    const bad = [
      { role: "scout", state: "working", line: "   " },
      { role: "scout", state: "working", line: "x".repeat(TEAM_LINE_MAX + 1) },
      { role: "analyst", state: "working", line: "ok" },
      { role: "scout", state: "sleeping", line: "ok" },
      { role: "scout", state: "working", line: "ok", agent: "-dash first" },
      { role: "scout", state: "working", line: "ok", agent: "a".repeat(41) },
    ];
    for (const value of bad) expect(() => parseTeamReport(value)).toThrow();
  });
});

describe("team store", () => {
  test("the same report twice keeps one line with the later time", () => {
    const { dir, profile } = dataDir();
    const store = new TeamStore(dir);
    store.report(profile, scouting, unixSeconds(now));
    const again = store.report(profile, { ...scouting, line: "  scanning   the watch list " }, unixSeconds(now + 30));
    expect(again).toEqual({ role: "scout", state: "working", line: "scanning the watch list", at: now + 30 });
    const log = cardOf(store.view(profile, unixSeconds(now + 31)), "scout").log;
    expect(log).toEqual([{ role: "scout", state: "working", line: "scanning the watch list", at: now + 30 }]);
    store.close();
  });

  test("changedElsewhere is true once after another connection writes", () => {
    const { dir, profile } = dataDir();
    const page = new TeamStore(dir);
    const bot = new TeamStore(dir);
    expect(page.changedElsewhere()).toBe(false);
    bot.report(profile, scouting, unixSeconds(now));
    expect(page.changedElsewhere()).toBe(true);
    expect(page.changedElsewhere()).toBe(false);
    page.close();
    bot.close();
  });

  test("a private-key marker or an unknown role stores nothing", () => {
    const { dir, profile } = dataDir();
    const store = new TeamStore(dir);
    expect(() => store.report(profile, { ...scouting, line: "found nsec1notarealkeyxxxxxxxx" }, unixSeconds(now))).toThrow(
      PrivateKeyInContentError,
    );
    expect(() => store.report(profile, { ...scouting, agent: "nsec1notarealkeyxxxxxxxx" }, unixSeconds(now))).toThrow(
      PrivateKeyInContentError,
    );
    expect(() => store.report(profile, { ...scouting, role: "analyst" }, unixSeconds(now))).toThrow(/role/);
    expect(store.view(profile, unixSeconds(now)).cards.every((card) => card.log.length === 0)).toBe(true);
    store.close();
  });
});

describe("team tools", () => {
  test("report_status shows on get_team and a wrong suggester id stores nothing", async () => {
    const { dir, profile } = dataDir();
    const store = new WorkStore(join(dir, "app.sqlite"));
    const team = new TeamStore(dir);
    const ctx = { profiles: [profile], store, now: () => unixSeconds(now), team };
    await expect(
      callTool(ctx, "report_status", { ...scouting, profileId: "example", suggesterId: "someone-else" }),
    ).rejects.toThrow(/different suggester/);
    const empty = (await callTool(ctx, "get_team", { profileId: "example" })) as TeamView;
    expect(empty.cards.every((card) => card.log.length === 0)).toBe(true);
    const stored = await callTool(ctx, "report_status", { ...scouting, profileId: "example", agent: "scout-1" });
    expect(stored).toEqual({ role: "scout", state: "working", line: "scanning the watch list", agent: "scout-1", at: now });
    const view = (await callTool(ctx, "get_team", { profileId: "example" })) as TeamView;
    expect(cardOf(view, "scout").log).toEqual([stored]);
    expect(view.connect).toMatch(/^node \/.+\/src\/cli\/main\.ts mcp --data \//);
    store.close();
    team.close();
  });

  test("research_scan waits without a watch list and clears outliers when the list is empty", async () => {
    const { dir, profile } = dataDir();
    const store = new WorkStore(join(dir, "app.sqlite"));
    const research = new ResearchStore(join(dir, "research.sqlite"));
    const ctx = { profiles: [profile], store, now: () => unixSeconds(now), research, dataDir: dir };
    const outlier = {
      kind: "outlier",
      id: "res_stale01",
      profileId: "example",
      authorPubkey: "ab".repeat(32),
      eventId: "cd".repeat(32),
      content: "stale note",
      multiplier: 9,
      baseline: 1,
      signals: { replies: 1, reposts: 0, reactions: 0, zaps: 0 },
      createdAt: now,
      scannedAt: now,
    };
    const brief = {
      kind: "brief",
      id: "res_brief01",
      profileId: "example",
      title: "Morning brief",
      summary: "Five notes worth a look.",
      createdAt: now,
    };
    research.insertFixture(outlier);
    research.insertFixture(brief);
    expect(await callTool(ctx, "research_scan", { profileId: "example" })).toEqual({
      status: "waiting",
      reason: "no watch list",
    });
    expect(research.list(profile.id).map((row) => row.id)).toEqual(["res_brief01", "res_stale01"]);

    mkdirSync(join(dir, "watch"), { recursive: true });
    writeFileSync(join(dir, "watch", "example.txt"), "# none yet\n");
    expect(await callTool(ctx, "research_scan", { profileId: "example" })).toEqual({
      status: "done",
      authors: 0,
      notes: 0,
      hits: 0,
      queries: 0,
    });
    expect(research.list(profile.id)).toEqual([brief]);

    const author = createMockSigner(mode);
    writeFileSync(join(dir, "watch", "example.txt"), `${author.npub}\n`);
    const quiet = { ...profile, relays: { ...profile.relays, configured: [] } };
    expect(await callTool({ ...ctx, profiles: [quiet] }, "research_scan", { profileId: "example" })).toEqual({
      status: "done",
      authors: 1,
      notes: 0,
      hits: 0,
      queries: 0,
    });
    store.close();
    research.close();
  });

  test("two mcp processes report at once and leave the other data files alone", async () => {
    const { dir } = dataDir();
    new WorkStore(join(dir, "app.sqlite")).close();
    new ResearchStore(join(dir, "research.sqlite")).close();
    const files = ["app.sqlite", "research.sqlite", "profiles.yaml"];
    const before = files.map((name) => readFileSync(join(dir, name)));
    const first = startMcp(dir);
    const second = startMcp(dir);
    const lines = (prefix: string) => Array.from({ length: 8 }, (_, index) => `${prefix} finished unit ${index + 1}`);
    const report = (mcp: ReturnType<typeof startMcp>, line: string) =>
      mcp.call("report_status", { ...scouting, profileId: "example", line });
    await Promise.all([...lines("first").map((line) => report(first, line)), ...lines("second").map((line) => report(second, line))]);
    const view = (await second.call("get_team", { profileId: "example" })) as TeamView;
    await Promise.all([first.stop(), second.stop()]);
    expect(cardOf(view, "scout").log.map((entry) => entry.line).sort()).toEqual([...lines("first"), ...lines("second")].sort());
    files.forEach((name, index) => expect(readFileSync(join(dir, name)).equals(before[index] ?? Buffer.alloc(0)), name).toBe(true));
  }, 30_000);
});

describe("mcp over http", () => {
  const mcpUrl = "http://127.0.0.1:4173/mcp";
  const headers = { host: "127.0.0.1:4173", "content-type": "application/json" };

  function post(app: ReturnType<typeof createApp>["app"], payload: unknown) {
    return app.request(mcpUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });
  }

  test("research_scan over POST /mcp waits when the watch list is missing", async () => {
    const { dir } = dataDir();
    const { app, close } = createApp({ dataDir: dir, now: () => unixSeconds(now) });
    try {
      const response = await post(app, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "research_scan", arguments: { profileId: "example" } },
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as { result: { content: { text: string }[] } };
      expect(JSON.parse(body.result.content[0]?.text ?? "")).toEqual({ status: "waiting", reason: "no watch list" });
    } finally {
      close();
    }
  });

  test("initialize and get_team answer on POST /mcp without a session", async () => {
    const { dir } = dataDir();
    const { app, close } = createApp({ dataDir: dir, now: () => unixSeconds(now) });
    const controller = new AbortController();
    const events = await app.request("http://127.0.0.1:4173/api/events", {
      headers: { host: "127.0.0.1:4173" },
      signal: controller.signal,
    });
    const reader = events.body?.getReader();
    if (!reader) throw new Error("no event stream");
    const seen = { value: "" };
    const decoder = new TextDecoder();
    const readUntil = async (needle: string) => {
      const deadline = Date.now() + 2000;
      while (!seen.value.includes(needle)) {
        if (Date.now() > deadline) throw new Error(`missing ${needle} in ${seen.value}`);
        const next = await reader.read();
        if (next.done) throw new Error(`event stream closed before ${needle}`);
        seen.value += decoder.decode(next.value, { stream: true });
      }
    };
    try {
      await readUntil("ready");
      const init = await post(app, { jsonrpc: "2.0", id: 1, method: "initialize" });
      expect(init.status).toBe(200);
      expect(await init.json()).toMatchObject({
        jsonrpc: "2.0",
        id: 1,
        result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "nostr-scheduler", version: "0.1.0" } },
      });
      const called = await post(app, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "get_team", arguments: { profileId: "example" } },
      });
      expect(called.status).toBe(200);
      const body = (await called.json()) as { jsonrpc: string; id: number; result: { content: { type: string; text: string }[] } };
      expect(body.jsonrpc).toBe("2.0");
      expect(body.id).toBe(2);
      const view = JSON.parse(body.result.content[0]?.text ?? "") as TeamView;
      expect(view.profileId).toBe("example");
      expect(view.suggesterId).toBe("example-suggester");
      expect(view.connect).toMatch(/^node \/.+\/src\/cli\/main\.ts mcp --data \//);
      expect(view.cards.map((card) => card.role.id)).toEqual(["director", "scout", "writer", "editor"]);
      await readUntil("changed");
      const note = await post(app, { jsonrpc: "2.0", method: "initialize" });
      expect(note.status).toBe(202);
      expect(await note.text()).toBe("");
      const bad = await app.request(mcpUrl, { method: "POST", headers, body: "{not json" });
      expect(bad.status).toBe(400);
      expect(await bad.json()).toEqual({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      const missing = await post(app, { jsonrpc: "2.0", id: "nope", method: "nope" });
      expect(missing.status).toBe(200);
      expect(await missing.json()).toEqual({ jsonrpc: "2.0", id: "nope", error: { code: -32000, message: "unknown method nope" } });
      const foreign = await app.request("http://evil.example/mcp", {
        method: "POST",
        headers: { host: "evil.example", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
      });
      expect(foreign.status).toBe(403);
    } finally {
      controller.abort();
      await reader.cancel();
      close();
    }
  });

  test("NOSTR_SCHEDULER_PUBLIC_HOST sets the connect URL when MCP_CONNECT is unset", () => {
    const previousConnect = process.env.NOSTR_SCHEDULER_MCP_CONNECT;
    const previousHost = process.env.NOSTR_SCHEDULER_PUBLIC_HOST;
    const { dir, profile } = dataDir();
    delete process.env.NOSTR_SCHEDULER_MCP_CONNECT;
    process.env.NOSTR_SCHEDULER_PUBLIC_HOST = "scheduler.example.com";
    try {
      const store = new TeamStore(dir);
      try {
        expect(store.view(profile, unixSeconds(now)).connect).toBe("https://scheduler.example.com/mcp");
      } finally {
        store.close();
      }
      process.env.NOSTR_SCHEDULER_MCP_CONNECT = "https://override.example/mcp";
      const override = new TeamStore(dir);
      try {
        expect(override.view(profile, unixSeconds(now)).connect).toBe("https://override.example/mcp");
      } finally {
        override.close();
      }
    } finally {
      if (previousConnect === undefined) delete process.env.NOSTR_SCHEDULER_MCP_CONNECT;
      else process.env.NOSTR_SCHEDULER_MCP_CONNECT = previousConnect;
      if (previousHost === undefined) delete process.env.NOSTR_SCHEDULER_PUBLIC_HOST;
      else process.env.NOSTR_SCHEDULER_PUBLIC_HOST = previousHost;
    }
  });

  test("NOSTR_SCHEDULER_MCP_CONNECT replaces the stdio command when it is set", () => {
    const previous = process.env.NOSTR_SCHEDULER_MCP_CONNECT;
    const { dir, profile } = dataDir();
    const restore = () => {
      if (previous === undefined) delete process.env.NOSTR_SCHEDULER_MCP_CONNECT;
      else process.env.NOSTR_SCHEDULER_MCP_CONNECT = previous;
    };
    try {
      process.env.NOSTR_SCHEDULER_MCP_CONNECT = "  http://127.0.0.1:4173/mcp  ";
      const store = new TeamStore(dir);
      try {
        expect(store.view(profile, unixSeconds(now)).connect).toBe("http://127.0.0.1:4173/mcp");
      } finally {
        store.close();
      }
      process.env.NOSTR_SCHEDULER_MCP_CONNECT = "   ";
      const blank = new TeamStore(dir);
      try {
        expect(blank.view(profile, unixSeconds(now)).connect).toMatch(/^node \/.+\/src\/cli\/main\.ts mcp --data \//);
      } finally {
        blank.close();
      }
    } finally {
      restore();
    }
  });
});

describe("team route", () => {
  test("GET /api/team needs no session and matches get_team on another connection", async () => {
    const { dir, profile } = dataDir();
    const { app, close } = createApp({ dataDir: dir, now: () => unixSeconds(now) });
    const store = new WorkStore(join(dir, "app.sqlite"));
    const team = new TeamStore(dir);
    const ctx = { profiles: [profile], store, now: () => unixSeconds(now), team };
    try {
      await callTool(ctx, "report_status", { ...scouting, profileId: "example" });
      const response = await app.request("http://127.0.0.1:4173/api/team?profileId=example", { headers: { host: "127.0.0.1:4173" } });
      expect(response.status).toBe(200);
      const body = (await response.json()) as TeamView;
      expect(body).toEqual(JSON.parse(JSON.stringify(await callTool(ctx, "get_team", { profileId: "example" }))));
      expect(cardOf(body, "scout").log).toEqual([{ role: "scout", state: "working", line: "scanning the watch list", at: now }]);
      expect(body.cards.filter((card) => card.role.id !== "scout").map((card) => card.log)).toEqual([[], [], []]);
    } finally {
      close();
      store.close();
      team.close();
    }
  });
});

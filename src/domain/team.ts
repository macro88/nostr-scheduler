export const TEAM_LINE_MAX = 200;
export const TEAM_LOG_LINES = 20;
export const TEAM_QUIET_SECONDS = 15 * 60;

export const TEAM_STATES = [
  { id: "working", label: "Working", means: "Doing a unit of work now." },
  { id: "waiting", label: "Waiting", means: "Nothing to do until someone else acts." },
  { id: "blocked", label: "Blocked", means: "Cannot go on until the operator acts." },
  { id: "done", label: "Done", means: "Finished for now." },
] as const;

export type TeamStateId = (typeof TEAM_STATES)[number]["id"];

export type TeamRole<Tool extends string = string> = {
  readonly id: string;
  readonly title: string;
  readonly job: string;
  readonly tools: readonly Tool[];
  readonly commands: readonly string[];
  readonly handsTo: string;
};

export const TEAM_ROLES = [
  {
    id: "director",
    title: "Director",
    job: "Read the contract. Start one worker for each other role and give that worker only the tools and commands on its row. Read cadence with get_criteria and fire times with list_queue. Give the writer the open slots in the next 7 days. Restart a worker whose card is quiet.",
    tools: ["get_team", "list_profiles", "get_criteria", "list_queue", "report_status"],
    commands: [],
    handsTo: "the writer",
  },
  {
    id: "scout",
    title: "Scout",
    job: "Call research_scan for this profile. Report the done summary of authors, notes, hits, and queries. Report waiting when the result says there is no watch list. Do not pass hits to the writer.",
    tools: ["get_team", "research_scan", "report_status"],
    commands: ["node src/cli/main.ts research scan <profileId> --data <dataDir>"],
    handsTo: "the operator, on Outliers",
  },
  {
    id: "writer",
    title: "Writer",
    job: "Draft one note, thread, or reply for each slot. Follow voice, topics, no-go topics, and post types from get_criteria. Read the feedback log and do not repeat a rejected idea. Call get_thread_context before a reply. Give each draft and its reason to the editor. Do not call suggest_post.",
    tools: ["get_team", "get_criteria", "get_thread_context", "report_status"],
    commands: [],
    handsTo: "the editor",
  },
  {
    id: "editor",
    title: "Editor",
    job: "Check each draft against the criteria and the feedback log. Return a failing draft to the writer with the reason. Check list_queue so two posts do not share a fire time. Submit a passing draft with suggest_post and the profile's suggester id. Put #morning in the rationale of the day's first batch. Report waiting while suggestions sit unreviewed.",
    tools: ["get_team", "get_criteria", "list_queue", "suggest_post", "report_status"],
    commands: [],
    handsTo: "the operator, in Inbox",
  },
] as const satisfies readonly TeamRole[];

export type TeamRoleId = (typeof TEAM_ROLES)[number]["id"];

export type TeamReport = {
  readonly role: TeamRoleId;
  readonly state: TeamStateId;
  readonly line: string;
  readonly at: number;
  readonly agent?: string;
};

export type TeamCard = {
  readonly role: TeamRole;
  readonly log: readonly TeamReport[];
  readonly quiet: boolean;
};

export type TeamView = {
  readonly profileId: string;
  readonly suggesterId: string;
  readonly connect: string;
  readonly steps: readonly string[];
  readonly rules: readonly string[];
  readonly humanJobs: readonly string[];
  readonly states: typeof TEAM_STATES;
  readonly cards: readonly TeamCard[];
};

const TEAM_STEPS = [
  "Add the MCP server with the connect field. Remote HTTPS sends Authorization: Bearer and a bot token.",
  "Run the director. The director starts one worker for each other role.",
  "Give each worker only the tools and commands on its card.",
  `Each worker calls report_status with this profileId and suggesterId, its role id, a state, and one line of at most ${TEAM_LINE_MAX} characters.`,
  "Report when the role starts, when its state changes, after each finished unit of work, and at least every 10 minutes while it works.",
];

const TEAM_RULES = [
  "No role approves, edits, rejects, discards, signs, queues, or sends. The CLI commands approve, reject, edit, sign, publish, and disconnect belong to the operator.",
  "No role asks for, reads, or stores an account private key.",
  "No role calls any /api route except GET /api/team.",
  "No role edits a file in the data directory.",
  "An outlier or a brief is not a post. Only the operator remixes one.",
];

const HUMAN_JOBS = [
  "Approve, edit, or reject each suggestion in Inbox.",
  "Sign each approved post with your own signer. Signing queues the post.",
  "Remix an outlier or a brief into a draft on Research.",
  "Write the criteria file and the watch list at data/watch/<profile>.txt.",
  "Set the profile, the relays, the signer, and the suggester id.",
  "Run the publisher and keep the machine awake. Sign-ahead is 7 days. Catch-up is 15 minutes. posts_per_day is a target, not a cap.",
];

const agentPattern = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;

function collapse(value: unknown, field: string): string {
  if (typeof value !== "string") throw new Error(`${field}: expected text`);
  return value.replace(/\s+/g, " ").trim();
}

function roleOf(value: unknown): TeamRoleId {
  const found = TEAM_ROLES.find((role) => role.id === value);
  if (!found) throw new Error(`role: use one of ${TEAM_ROLES.map((role) => role.id).join(", ")}`);
  return found.id;
}

function stateOf(value: unknown): TeamStateId {
  const found = TEAM_STATES.find((state) => state.id === value);
  if (!found) throw new Error(`state: use one of ${TEAM_STATES.map((state) => state.id).join(", ")}`);
  return found.id;
}

export function parseTeamReport(value: unknown): Omit<TeamReport, "at"> {
  if (typeof value !== "object" || value === null) throw new Error("report: expected an object");
  const raw = value as Record<string, unknown>;
  const line = collapse(raw.line, "line");
  if (line.length === 0) throw new Error("line: write one short line");
  if (line.length > TEAM_LINE_MAX) throw new Error(`line: keep it to ${TEAM_LINE_MAX} characters`);
  const report = { role: roleOf(raw.role), state: stateOf(raw.state), line };
  if (raw.agent === undefined || raw.agent === null) return report;
  const agent = collapse(raw.agent, "agent");
  if (!agentPattern.test(agent)) throw new Error("agent: 1 to 40 letters, digits, spaces, dots, underscores, or dashes");
  return { ...report, agent };
}

export function teamView(args: {
  profileId: string;
  suggesterId: string;
  connect: string;
  reports: readonly TeamReport[];
  now: number;
}): TeamView {
  const newestFirst = [...args.reports].sort((left, right) => right.at - left.at);
  const cards = TEAM_ROLES.map((role): TeamCard => {
    const log = newestFirst.filter((report) => report.role === role.id).slice(0, TEAM_LOG_LINES);
    const latest = log[0];
    const quiet = latest !== undefined && latest.state === "working" && args.now - latest.at > TEAM_QUIET_SECONDS;
    return { role, log, quiet };
  });
  return {
    profileId: args.profileId,
    suggesterId: args.suggesterId,
    connect: args.connect,
    steps: TEAM_STEPS,
    rules: TEAM_RULES,
    humanJobs: HUMAN_JOBS,
    states: TEAM_STATES,
    cards,
  };
}

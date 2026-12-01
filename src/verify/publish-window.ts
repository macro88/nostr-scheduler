import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { unixSeconds } from "../domain/brand.ts";
import { createMockSigner } from "../mock-signer/index.ts";
import { loadProfiles } from "../profiles/load.ts";
import { publishDue, virtualClock } from "../publisher/publish.ts";
import { signApproved } from "../signers/batch.ts";
import type { Draft, PerRelayResult, Profile, RelayUrl, SignedEvent } from "../domain/types.ts";
import { WorkStore } from "../work/store.ts";

export const PUBLISH_WINDOW_SECONDS = 4;
const SIGN_AT = 1_700_000_000;
const DELAYS = [1] as const;

type Answer = "accept" | "reject" | "reject-once";
type SleepKind = "exact" | "oversleep";

type Offer = {
  readonly relay: string;
  readonly eventId: string;
  readonly createdAt: number;
  readonly now: number;
  readonly index: number;
  readonly accepted: boolean;
  readonly earlierAccepted: boolean;
};

export type PublishWindowViolation = {
  readonly scenario: string;
  readonly property: string;
  readonly detail: string;
};

type Shape = {
  readonly label: string;
  readonly fires: readonly number[];
  readonly events: readonly SignedEvent[];
};

function inWindow(createdAt: number, now: number): boolean {
  return createdAt <= now && now <= createdAt + PUBLISH_WINDOW_SECONDS;
}

function accepts(answer: Answer, seen: number): boolean {
  if (answer === "accept") return true;
  if (answer === "reject") return false;
  return seen >= 1;
}

function startOffsets(fires: readonly number[]): number[] {
  const points = new Set<number>();
  for (const fire of fires) {
    points.add(fire - 1);
    points.add(fire);
    points.add(fire + PUBLISH_WINDOW_SECONDS);
    points.add(fire + PUBLISH_WINDOW_SECONDS + 1);
  }
  return [...points].sort((left, right) => left - right);
}

function profileWithRelays(profile: Profile, count: number): Profile {
  return {
    ...profile,
    relays: { ...profile.relays, configured: profile.relays.configured.slice(0, count) },
  };
}

const EXAMPLE_CRITERIA = new URL("../../examples/criteria/example-profile.md", import.meta.url);

function storeFor(profile: Profile): { dir: string; store: WorkStore; profile: Profile } {
  const dir = mkdtempSync(join(tmpdir(), "publish-window-"));
  copyFileSync(EXAMPLE_CRITERIA, join(dir, "criteria.md"));
  const local = { ...profile, criteriaPath: join(dir, "criteria.md") };
  return { dir, store: new WorkStore(join(dir, "app.sqlite")), profile: local };
}

async function signShape(args: {
  profile: Profile;
  signer: ReturnType<typeof createMockSigner>;
  label: string;
  fires: readonly number[];
}): Promise<Shape> {
  const opened = storeFor(args.profile);
  const store = opened.store;
  const profile = opened.profile;
  try {
    const first = args.fires[0];
    const second = args.fires[1];
    if (first === undefined) throw new Error(`${args.label} has no time`);
    const draft: Draft =
      second === undefined
        ? { type: "note", content: args.label, proposedFireAt: unixSeconds(SIGN_AT + first) }
        : {
            type: "thread",
            segments: [
              { content: `${args.label} part 1`, proposedFireAt: unixSeconds(SIGN_AT + first) },
              { content: `${args.label} part 2`, proposedFireAt: unixSeconds(SIGN_AT + second) },
            ],
          };
    const suggested = store.suggest({
      profile,
      suggesterId: profile.suggesterId,
      draft,
      rationale: args.label,
      at: unixSeconds(SIGN_AT),
    });
    store.transition(suggested.id, { type: "approve" }, unixSeconds(SIGN_AT), profile);
    const item = store.get(suggested.id);
    if (item.status !== "approved") throw new Error(`${args.label} did not approve`);
    const signed = await signApproved({
      signer: args.signer,
      item,
      now: unixSeconds(SIGN_AT),
      maxAheadSeconds: 7 * 24 * 60 * 60,
      relayHint: args.profile.relays.configured[0],
    });
    return { label: args.label, fires: args.fires, events: signed.events };
  } finally {
    store.close();
    rmSync(opened.dir, { recursive: true, force: true });
  }
}

function queue(profile: Profile, shape: Shape): { dir: string; store: WorkStore; profile: Profile } {
  const opened = storeFor(profile);
  const store = opened.store;
  const local = opened.profile;
  const fire = shape.fires[0] ?? 0;
  const suggested = store.suggest({
    profile: local,
    suggesterId: local.suggesterId,
    draft: { type: "note", content: shape.label, proposedFireAt: unixSeconds(SIGN_AT + fire) },
    rationale: shape.label,
    at: unixSeconds(SIGN_AT),
  });
  store.transition(suggested.id, { type: "approve" }, unixSeconds(SIGN_AT), local);
  store.transition(suggested.id, { type: "sign", events: [...shape.events] }, unixSeconds(SIGN_AT));
  store.transition(suggested.id, { type: "enqueue" }, unixSeconds(SIGN_AT));
  return opened;
}

function checkOffers(scenario: string, offers: readonly Offer[], alreadyAccepted: ReadonlySet<string>): PublishWindowViolation[] {
  const violations: PublishWindowViolation[] = [];
  for (const offer of offers) {
    if (!inWindow(offer.createdAt, offer.now)) {
      violations.push({
        scenario,
        property: "outside window",
        detail: `handed a note to ${offer.relay} at ${offer.now}, note time ${offer.createdAt}, window ends ${offer.createdAt + PUBLISH_WINDOW_SECONDS}`,
      });
    }
    if (offer.index > 0 && !offer.earlierAccepted) {
      violations.push({
        scenario,
        property: "later part first",
        detail: `handed part ${offer.index + 1} to ${offer.relay} before part ${offer.index} was accepted`,
      });
    }
    if (alreadyAccepted.has(offer.eventId)) {
      violations.push({
        scenario,
        property: "offered after accept",
        detail: `a later tick handed an already accepted note to ${offer.relay}`,
      });
    }
  }
  return violations;
}

function checkDue(args: {
  scenario: string;
  events: readonly SignedEvent[];
  accepted: ReadonlySet<string>;
  now: number;
  offers: readonly Offer[];
}): PublishWindowViolation[] {
  const pendingIndex = args.events.findIndex((event) => !args.accepted.has(event.id));
  const pending = pendingIndex < 0 ? undefined : args.events[pendingIndex];
  if (!pending) return [];
  const offered = args.offers.some((offer) => offer.eventId === pending.id);
  if (inWindow(pending.created_at, args.now) && !offered) {
    return [
      {
        scenario: args.scenario,
        property: "due note not offered",
        detail: `clock ${args.now} is inside the window for part ${pendingIndex + 1} at ${pending.created_at}, and no relay was asked`,
      },
    ];
  }
  if (!inWindow(pending.created_at, args.now) && offered) {
    return [
      {
        scenario: args.scenario,
        property: "outside window",
        detail: `clock ${args.now} is outside the window for part ${pendingIndex + 1} at ${pending.created_at}, and a relay was asked`,
      },
    ];
  }
  return [];
}

async function runTick(args: {
  scenario: string;
  profile: Profile;
  shape: Shape;
  store: WorkStore;
  clock: ReturnType<typeof virtualClock>;
  policies: readonly Answer[];
  sleep: SleepKind;
  overlap: boolean;
  seen: Map<string, number>;
  accepted: Set<string>;
}): Promise<PublishWindowViolation[]> {
  const offers: Offer[] = [];
  const started = args.clock.now();
  const acceptedBefore = new Set(args.accepted);
  const violations: PublishWindowViolation[] = [];
  let nested = false;
  const transport = {
    async publish(relay: RelayUrl, event: SignedEvent): Promise<PerRelayResult> {
      const index = args.shape.events.findIndex((item) => item.id === event.id);
      const key = `${relay} ${event.id}`;
      const seen = args.seen.get(key) ?? 0;
      args.seen.set(key, seen + 1);
      const policy = args.policies[args.profile.relays.configured.indexOf(relay)] ?? "reject";
      const accepted = accepts(policy, seen);
      const earlier = index > 0 ? args.shape.events[index - 1] : undefined;
      offers.push({
        relay,
        eventId: event.id,
        createdAt: event.created_at,
        now: args.clock.now(),
        index,
        accepted,
        earlierAccepted: earlier !== undefined && args.accepted.has(earlier.id),
      });
      if (accepted) args.accepted.add(event.id);
      return { relay, accepted, message: accepted ? "" : "no" };
    },
  };
  const sleep = async (seconds: number) => {
    if (args.overlap && !nested) {
      nested = true;
      violations.push(...(await runTick({ ...args, scenario: `${args.scenario} nested tick`, overlap: false, sleep: "exact" })));
      args.clock.advance(seconds);
      return;
    }
    args.clock.advance(args.sleep === "oversleep" ? seconds + PUBLISH_WINDOW_SECONDS + 1 : seconds);
  };
  try {
    await publishDue({
      store: args.store,
      profiles: [args.profile],
      transport,
      now: () => args.clock.now(),
      windowSeconds: PUBLISH_WINDOW_SECONDS,
      sleep,
      delays: DELAYS,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "tick failed";
    const detail =
      message === "cannot sent a sent item"
        ? "a second tick marked the note sent while the first tick was waiting to retry, then the first tick tried to mark it sent again"
        : message;
    violations.push({ scenario: args.scenario, property: "overlapping ticks", detail });
  }
  violations.push(...checkOffers(args.scenario, offers, acceptedBefore));
  violations.push(
    ...checkDue({
      scenario: args.scenario,
      events: args.shape.events,
      accepted: acceptedBefore,
      now: started,
      offers,
    }),
  );
  return violations;
}

async function runScenario(args: {
  scenario: string;
  profile: Profile;
  shape: Shape;
  start: number;
  policies: readonly Answer[];
  sleep: SleepKind;
  followGap: number | null;
  overlap: boolean;
}): Promise<PublishWindowViolation[]> {
  const opened = queue(args.profile, args.shape);
  const store = opened.store;
  const profile = opened.profile;
  try {
    const clock = virtualClock(SIGN_AT + args.start);
    const seen = new Map<string, number>();
    const accepted = new Set<string>();
    const violations = await runTick({
      scenario: args.scenario,
      profile,
      shape: args.shape,
      store,
      clock,
      policies: args.policies,
      sleep: args.sleep,
      overlap: args.overlap,
      seen,
      accepted,
    });
    if (args.followGap !== null) {
      clock.advance(args.followGap);
      violations.push(
        ...(await runTick({
          scenario: `${args.scenario} then +${args.followGap}s`,
          profile,
          shape: args.shape,
          store,
          clock,
          policies: args.policies,
          sleep: "exact",
          overlap: false,
          seen,
          accepted,
        })),
      );
    }
    return violations;
  } finally {
    store.close();
    rmSync(opened.dir, { recursive: true, force: true });
  }
}

export async function checkPublishWindow(): Promise<{ scenarios: number; violations: readonly PublishWindowViolation[] }> {
  process.env.NOSTR_SCHEDULER_MODE = "test";
  const dir = mkdtempSync(join(tmpdir(), "publish-window-profile-"));
  try {
    const signer = createMockSigner();
    const criteria = join(dir, "criteria.md");
    copyFileSync(EXAMPLE_CRITERIA, criteria);
    const yaml = [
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
      "      - ws://127.0.0.1:2",
      "    read_nip65: false",
      "    criteria_path: criteria.md",
      "",
    ].join("\n");
    writeFileSync(join(dir, "profiles.yaml"), yaml);
    const loaded = loadProfiles(join(dir, "profiles.yaml"), { NOSTR_SCHEDULER_MODE: "test" })[0];
    if (!loaded) throw new Error("missing profile");
    const shapes = [
      await signShape({ profile: loaded, signer, label: "one note", fires: [0] }),
      await signShape({ profile: loaded, signer, label: "one note", fires: [4] }),
      await signShape({ profile: loaded, signer, label: "one note", fires: [8] }),
      await signShape({ profile: loaded, signer, label: "thread", fires: [0, 1] }),
      await signShape({ profile: loaded, signer, label: "thread", fires: [0, 8] }),
    ];
    const oneRelayPolicies: readonly (readonly Answer[])[] = [["accept"], ["reject"], ["reject-once"]];
    const twoRelayPolicies: readonly (readonly Answer[])[] = [
      ["reject", "accept"],
      ["reject", "reject"],
      ["accept", "accept"],
    ];
    const sleeps: readonly SleepKind[] = ["exact", "oversleep"];
    const violations: PublishWindowViolation[] = [];
    let scenarios = 0;
    for (const shape of shapes) {
      for (const start of startOffsets(shape.fires)) {
        for (const sleep of sleeps) {
          for (const [count, policies] of [
            [1, oneRelayPolicies],
            [2, twoRelayPolicies],
          ] as const) {
            for (const policy of policies) {
              scenarios += 1;
              const name = `${shape.label} fires ${shape.fires.join(",")} start ${start} relays ${count} ${policy.join("/")} ${sleep}`;
              violations.push(
                ...(await runScenario({
                  scenario: name,
                  profile: profileWithRelays(loaded, count),
                  shape,
                  start,
                  policies: policy,
                  sleep,
                  followGap: null,
                  overlap: false,
                })),
              );
            }
          }
        }
      }
    }
    const followUps: readonly { shape: number; start: number; gap: number; policy: readonly Answer[] }[] = [
      { shape: 0, start: 0, gap: 1, policy: ["accept"] },
      { shape: 0, start: -1, gap: 1, policy: ["accept"] },
      { shape: 0, start: PUBLISH_WINDOW_SECONDS + 1, gap: 1, policy: ["accept"] },
      { shape: 4, start: 0, gap: 8, policy: ["accept"] },
    ];
    for (const follow of followUps) {
      const shape = shapes[follow.shape];
      if (!shape) continue;
      scenarios += 1;
      violations.push(
        ...(await runScenario({
          scenario: `${shape.label} fires ${shape.fires.join(",")} start ${follow.start} then +${follow.gap}s`,
          profile: profileWithRelays(loaded, 1),
          shape,
          start: follow.start,
          policies: follow.policy,
          sleep: "exact",
          followGap: follow.gap,
          overlap: false,
        })),
      );
    }
    const overlapShape = shapes[3];
    if (overlapShape) {
      scenarios += 1;
      violations.push(
        ...(await runScenario({
          scenario: "two ticks overlap on a two-part thread",
          profile: profileWithRelays(loaded, 1),
          shape: overlapShape,
          start: 1,
          policies: ["reject-once"],
          sleep: "exact",
          followGap: null,
          overlap: true,
        })),
      );
    }
    return { scenarios, violations };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const result = await checkPublishWindow();
  console.log(
    `Checked ${result.scenarios} schedules. Window is ${PUBLISH_WINDOW_SECONDS}s. Each schedule is one signed note, or a two-part thread, one or two relays, and one or two publish ticks.`,
  );
  if (result.violations.length === 0) {
    console.log("No violations.");
    return;
  }
  for (const violation of result.violations) {
    console.log(`${violation.property}: ${violation.scenario}: ${violation.detail}`);
  }
  process.exitCode = 1;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "failed");
    process.exit(1);
  });
}

---
name: verify-publish-window
description: Check that the publisher never hands a signed note to a relay before its time or after its catch-up window, and never hands a later thread part over before an earlier part was accepted. Use when a change touches publishing, the catch-up decision, retries, or publish --watch.
---

# Publish window

A signed note may reach a relay only at its `created_at` or later, and no later than `created_at` plus the catch-up window. A later part of a thread may reach a relay only after an earlier part has been accepted. A part that is already inside that window on a tick must be offered on that tick.

The check runs the real `publishDue` function. It does not use a separate model of the publisher. TypeScript has no verifier that runs on this source, so the check executes every schedule inside the bound below.

## When to run

Run it when a change touches any of these:

- `src/publisher/publish.ts`, functions `publishDue`, `publishItem`, and `publishEvent`
- `src/domain/catchup.ts`, function `decideCatchUp`
- the `publish --watch` interval in `src/cli/main.ts`
- `src/verify/publish-window.ts`

A change that does not touch those files is outside this check.

## Command

From the repository root, with Node 22 or newer:

```bash
node --disable-warning=ExperimentalWarning src/verify/publish-window.ts
```

The script sets `NOSTR_SCHEDULER_MODE=test` itself. It uses the mock signer and no network. It takes a few seconds.

## How to read the result

The first line is the number of schedules and the window used.

Exit 0 and the line `No violations.` means every schedule held, including the overlapping ticks.

Exit 1 with exactly this line is the known finding, confirmed against commit `b69d15263178daf16e2a061b8c24b84d593402ce`:

```text
overlapping ticks: two ticks overlap on a two-part thread: a second tick marked the note sent while the first tick was waiting to retry, then the first tick tried to mark it sent again
```

That line is a product bug, not a fault in the checker. Do not delete the overlap schedule to make the command exit 0. Do not change `src/publisher/publish.ts` unless the user asks.

Any other `property: scenario: detail` line is a new break. A stack trace, or an error about the criteria file, the signer, or SQLite, is a fault in the run. Fix the run before treating it as a publisher bug.

## The known finding

1. A two-part thread is due.
2. The first tick asks the relay for the first part. The relay refuses.
3. The tick waits out its one-second retry. `publish --watch` starts the next tick on that same one-second interval, from `src/cli/main.ts`.
4. The second tick gets an acceptance for both parts and marks the note sent.
5. The first tick wakes up and tries to mark the same note sent. `applyCommand` throws `cannot sent a sent item`.

The note was sent once. The signed event id does not become a second post. The tick throws, and the watch loop does not catch that rejection.

## What a broken publisher looks like

Deleting the `wait` return in `publishItem` makes lines that start with `outside window`. One of them hands the note to `ws://127.0.0.1:9` one second before `created_at`. That deletion was tried and then restored. The command went back to the single known finding.

## Bound

- Catch-up window is 4 seconds. `decideCatchUp` uses the same comparison for the 15-minute default. This command does not wait out 15 minutes.
- Each schedule is one signed note, or a thread of two parts.
- One or two loopback relays.
- A relay accepts, refuses, or refuses once and then accepts.
- Sleep moves a virtual clock by the retry delay, or by that delay plus the whole window.
- Four schedules run a second tick after a gap.
- One schedule starts the second tick inside the first tick's retry wait.

317 schedules. The first line of the command prints the count it actually ran.

## Not covered

- A real relay, or a NIP-65 relay list.
- More than two thread parts, or more than two relays.
- Wall-clock sleep.
- Every interleaving of two ticks. Only the one where the second tick finishes during the first tick's retry wait.
- Asking a second relay for the same signed event in the same attempt. That is one Nostr event, so the check does not call it a second post.
- A later thread part that is still inside its own window when an earlier part is already late. `publishItem` marks the whole item missed and does not offer the later part. This check does not require that later part to be sent.

## Coverage record

Confirmed at commit `b69d15263178daf16e2a061b8c24b84d593402ce`. The covered product code is:

- `publishDue`, `publishItem`, and `publishEvent` in `src/publisher/publish.ts`
- `decideCatchUp` in `src/domain/catchup.ts`
- the `publish --watch` interval in `src/cli/main.ts`

Move that commit forward only after you have read those functions at the new commit, re-run the command, and the result is still the known finding or a result you intended by changing the product. If the covered files differ from that commit and you have not re-run, the check may no longer describe the code.

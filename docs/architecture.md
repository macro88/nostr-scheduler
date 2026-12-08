# Architecture

A local TypeScript program for composing and scheduling Nostr posts. One suggester per profile proposes posts against a criteria file. You review and sign them with your own signer. The app stores signed events and broadcasts each one at its `created_at`, never earlier.

## Constraints

- Zero custody of an account `nsec`. The process never asks for one and has no type that can hold one.
- You sign every post. The MCP server cannot sign or publish.
- A signed event is frozen. Changing the text or the time means discard and sign again.
- Relays reject events whose `created_at` is too far in the future. Pre-signed events stay local until fire time.
- v1 post types are short notes (kind 1), threads (kind 1 with NIP-10 root and reply tags), and replies to other people's posts.

## Modules

```
src/domain/        types, parsers, state transitions
src/criteria/      criteria files and the feedback log
src/profiles/      profile files
src/work/          SQLite inbox, queue, and publish log
src/research/      outliers, briefs, and source posts
src/team/          role contract and status log
src/signers/       NIP-07, NIP-46, and the NIP-55 refusal
src/publisher/     fire at created_at, retries, sent and failed
src/mcp/           loopback tool server
src/cli/           review, sign, publish, status
src/mock-signer/   the only module that may mint a throwaway account key
src/test-relay/    in-process relay for tests and the demo
```

The queue and the publisher depend on signed events and relay URLs. Criteria stay in files you can edit. The inbox, the queue, and the publish log stay in SQLite.

## Signing

Every adapter takes an unsigned kind-1 event and returns a signed one. Callers check the id, the signature, and that the payload still matches before the queue will store it.

- NIP-07. Node cannot see `window.nostr`. The app binds `127.0.0.1`, serves one page, and that page calls `window.nostr.signEvent`. The page has no field for a secret. If no signer is present, the page says so and the session fails.
- NIP-46. Sign shows a `nostrconnect://` QR for Amber (and other bunkers) and listens for the connect reply. You can still paste a `bunker://` URI. The profile stores the bunker URI after pairing. During review the app talks to that bunker over the relays in the URI. The session key that encrypts that traffic is created in `src/signers/nip46-session.ts`. It is stored in the OS keychain. A mode `0600` file is used only after an explicit opt-in, and an old file is moved into the keychain and deleted. The connect request asks only for `sign_event` on kind 1.
- NIP-55. This is an Android intent flow. On a desktop the adapter refuses and tells you to use a bunker.

Batch signing walks approved items in order. A thread is signed root first. Each reply is built with the signed root id, then signed. `created_at` is the scheduled time.

## Lifecycle

`suggestion` to `approved` to `signed` to `queued`, then `sent`, `failed`, or `missed`.

A suggestion may be rejected. An approved, signed, queued, or failed item may be discarded. Missed and discarded items stay in the log. A replacement is a new suggestion with a new time. The old signed payload is not reused.

Transition functions accept only the legal starting state. The queue parses signed events at the boundary and will not store an event whose id or signature fails.

## Publisher

The publisher asks for queued items and, for each event, applies the catch-up rule in `DEFAULTS.md`.

- Before `created_at`, wait.
- Inside the window, publish to every configured relay.
- Past the window, mark the item missed and do not publish.

An item is `sent` when at least one relay accepts it. Relays that refuse are retried with backoff until the window ends. If none accept, the item is `failed`. The publisher never rewrites `created_at`.

Threads go out root first. A later event still waits for its own `created_at`.

## Research

Outliers, briefs, and source posts are research records. `src/research/store.ts` stores them in `data/research.sqlite`. `GET /api/research` lists the records. The inbox shows records with kind `brief` and does not approve them. It groups each suggestion by the first `#tag` in its rationale. A suggestion with no tag groups by the day it was created. The morning pack is the `#morning` tag, or today's untagged suggestions when that tag is absent. A `profileId` query limits the list to one profile. `/api/items` reads `data/app.sqlite` only. No MCP tool reads or writes research records. Signing and publishing do not read `data/research.sqlite`.

`data/watch/<profile-id>.txt` lists curated public npubs, one per line. Blank lines and lines that start with `#` are ignored. `node src/cli/main.ts research scan [profile]` reads that file and the profile's configured relays. It does not approve or sign.

The scan keeps up to 50 kind-1 notes per npub and drops a note whose content is blank. Engagement is the number of public replies (kind 1), reposts (kind 6), reactions (kind 7), and zap receipts (kind 9735) that tag the note. Each kind counts once, with equal weight. `scoreOutlier` divides that count by the mean engagement of the author's other notes in the window. When that mean is 0, the multiplier is the post's own count. The scan stores an `OutlierHit` when the multiplier is at least 2. A later scan replaces that profile's outlier hits and leaves briefs and source posts in place. The Outliers screen lists the hits for the open profile. Choosing a row shows the author, the multiplier, and the note. Approval stays on Inbox. A missing watch file changes nothing. No configured relay changes nothing. A relay that does not answer leaves the stored hits unchanged.

The Research screen shows one record as read-only source text beside an editor. Save to drafts calls `POST /api/drafts` and stores a manual draft. `POST /api/research/:id/remix` sets `remixedAt` on that row. The first stamp stays if the call runs again. The research row does not become a work item. Compose shows one Primal-style note preview. Attach image or video by https URL, or upload when `NOSTR_SCHEDULER_MEDIA_UPLOAD` is set. Sign & schedule approves and asks the browser signer or bunker immediately; if no signer is ready it opens Sign. Unsigned notes stay local and never send. Publish still waits until fire time. A later scan still replaces outlier rows, so an outlier's `remixedAt` does not survive that scan. Briefs and source posts keep the stamp.

The Performance screen reads the operator's own public notes from configured relays. Engagement is the same public reply, repost, reaction, and zap tally used for outliers. Notes are ranked by multiplier against the operator's other notes in the window. The top and bottom 20% get Do more and Do less labels. The view never approves, signs, or queues.

The Dashboard screen is a read-only operator desk for the loaded profile. `GET /api/dashboard` returns one `DashboardReport`: a kind 0 profile card (picture, banner, nip05, website), OHLC candles for followers, following, notes, replies, engagement, and zaps over `1d` / `1w` / `1m`, plus queue pulse, hour heat, and a performance strip. Level metrics persist in `metric_snapshots` inside `data/research.sqlite`. Followers stay null when a cheap count is unavailable. The page never approves, signs, or publishes.

The Lookup screen reads one pasted npub from that npub's NIP-65 write relays. It finds the list with a kind 10002 query on the operator's configured relays, then reads kind 0 and notes from the write relays. Test and demo modes still refuse a non-loopback URL. Production lookup does not use the operator's `allowPublicRelays` publish flag. The form sets a record count (1 to 500, default 100) and a date preset (`1d`, `7d`, `14d`, `30d`, `60d`, `90d`, default 90 days). `GET /api/profile-lookup` sends those as `limit` and `range`, and the relay filters use NIP-01 `since` and `until`. A relay page is 100 events. A later page uses `until` from the oldest event on the previous page. A short page ends the scan. The page shows the public kind 0 name and about, how often that author posts, the mix of notes, replies, quotes, and reposts, and up to five words that appear in at least two notes. Topic pillars stay a word-frequency count. `GET /api/profile-lookup` does not write a work item or a research record. It does not follow, message, or draft a post.

## MCP

The server exposes exactly `list_profiles`, `get_criteria`, `get_thread_context`, `suggest_post`, `list_queue`, `get_team`, and `report_status`. A test fails if that list changes or if a tool name contains `sign` or `publish`. `suggest_post` writes a suggestion. It does not approve, sign, or enqueue. `list_queue` is read-only.

`get_team` and `GET /api/team` return one document from `src/domain/team.ts`. The roles are director, scout, writer, and editor. Only the editor lists `suggest_post`. The scout is the only role with a command, and that command is `research scan`. `report_status` appends one row to `data/team.sqlite`. The card status is the newest row. A repeated report with the same state, line, and agent updates the time and inserts nothing. The HTTP process notices a write from the MCP process by reading `PRAGMA data_version` once a second while a page is open, then calls the existing event stream. No team route writes, and no team tool approves, signs, or publishes.

## Data on disk

```
data/profiles.yaml
data/criteria/<id>.md
data/criteria/<id>.feedback.yaml
data/watch/<id>.txt
data/app.sqlite
data/research.sqlite
data/team.sqlite
data/nip46/client.json    # only when file storage was explicitly opted in
```

The demo uses `data/demo/` and a throwaway key that is not written into that directory.

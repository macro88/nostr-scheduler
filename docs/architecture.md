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
src/auth/          NIP-98 login and profile-link proofs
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
- NIP-46. Sign and login each show a `nostrconnect://` QR for Amber (and other bunkers) and listen for the connect reply. You can still paste a `bunker://` URI. Login does not store that URI. The profile stores the bunker URI after pairing. During review the app talks to that bunker over the relays in the URI. The session key that encrypts that traffic is created in `src/signers/nip46-session.ts`. It is stored in the OS keychain. A mode `0600` file is used only after an explicit opt-in, and an old file is moved into the keychain and deleted. The connect request asks for `sign_event` on kind 1 and on kind 27235. A bunker that already granted kind 1 only needs a fresh pair before it can sign a login.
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

The server exposes exactly `list_profiles`, `get_criteria`, `get_thread_context`, `suggest_post`, `list_queue`, `get_team`, `report_status`, and `research_scan`. A test fails if that list changes or if a tool name contains `sign` or `publish`. `suggest_post` writes a suggestion. It does not approve, sign, or enqueue. `list_queue` is read-only.

`get_team` and `GET /api/team` return one document from `src/domain/team.ts`. The roles are director, scout, writer, and editor. Only the editor lists `suggest_post`. The scout calls `research_scan`, which reads that profile's watch list and writes the research store. The scout is the only role with a command, and that command is `research scan`. `report_status` appends one row to `data/team.sqlite`. The card status is the newest row. A repeated report with the same state, line, and agent updates the time and inserts nothing. A `tools/call` on this process calls the event stream immediately. The HTTP process notices a write from a separate MCP process by reading `PRAGMA data_version` once a second while a page is open, then calls the existing event stream. No team route writes, and no team tool approves, signs, or publishes.

## Data on disk

```
data/.tenant-key          # only when NOSTR_SCHEDULER_KEK is set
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

## Encryption at rest

`NOSTR_SCHEDULER_KEK` is the platform key. The value is 32 bytes, as 64 hex characters or as base64. When the variable is unset or blank, `profiles.yaml` and `nip46/client.json` stay plaintext. That is the local default. SQLite files stay plaintext.

When the variable is set, the data directory gets one `.tenant-key`. Tenancy off uses `data/.tenant-key`. Tenancy on uses `data/tenants/<id>/.tenant-key`. The file text is `nskey1.` plus the base64url of a 12-byte IV, the AES-256-GCM ciphertext, and the 16-byte tag. The plaintext is a random 32-byte data key. The platform key wraps that data key. The additional authenticated data is the prefix `nskey1.`.

`profiles.yaml` and `nip46/client.json` use the same layout with the prefix `nsenc1.`. The data key encrypts those files. A file that does not start with `nsenc1.` is read as plaintext. The next save writes `nsenc1.` when the platform key is set. A wrong key or a damaged ciphertext fails authentication. The process does not replace `.tenant-key` in that case.

## Login and profile links

Login and profile linking sign a [NIP-98](https://github.com/nostr-protocol/nips/blob/master/98.md) event. The kind is 27235. The content is empty. The tags, in order, are `u`, `method`, and `challenge`. Verify requires those three tags and no others.

The sign-in page offers two choices. Browser extension signs a challenge from `POST /api/auth/challenge` and posts the event to `POST /api/auth/verify`. Nostr Connect shows a QR for Amber.

`POST /api/auth/connect` starts that QR. The body may include `npub`. The response is `pendingId`, `connectUri`, and `relays`. `connectUri` is a `nostrconnect://` URI. The request asks for `sign_event` on kind 1 and kind 27235. No profile is required. The relays are `NOSTR_SCHEDULER_CONNECT_RELAYS`, a comma-separated list. When that variable is unset, the server uses `wss://relay.damus.io` and `wss://nos.lol`. When a relay refuses the connection, login tries the next relay in that list. A pending connect expires after 5 minutes.

`POST /api/auth/connect/await` takes `pendingId` and an optional `npub`. The server waits for Amber, reads the bunker pubkey, and rejects the login when `npub` does not match. It then asks the bunker to sign a NIP-98 challenge. The response is the same session JSON as `POST /api/auth/verify`. The server does not store the bunker URI. A bunker that already granted kind 1 only needs a fresh pair before it can sign a login.

The page can also post a pasted `bunker://` URL to `POST /api/auth/verify-bunker`. The server asks that bunker to sign the same event. A valid proof loads or creates the account and sets the `ns_session` cookie. Calls after verify send that cookie.

A link proof uses the same kind, empty content, and tag order. `POST /api/profiles/links/challenge` returns the unsigned event. `POST /api/profiles/links` checks the signature. On a link proof, `u` is the absolute URL of `/api/profiles/links`. On a login proof, `u` is the absolute URL of `/api/auth/verify`.

The three tags are these.

- `u` is the absolute verify URL.
- `method` is `POST`.
- `challenge` is the stored challenge id.

`POST /api/auth/verify` also accepts a JSON body with `signature`, or an `Authorization: Nostr` header. The header value is the base64 JSON of the signed event.

The server rejects a proof 5 minutes after `created_at`. The signed `created_at` must equal the time on the issued event. The 5-minute window leaves time to approve the event in Amber. NIP-98 suggests a window of about 60 seconds.

The server builds `u` from the `Host` header on the challenge request. The verify request has to use that same host. `localhost` and `127.0.0.1` are different hosts. A signature whose `u` is `http://localhost:4173/api/auth/verify` fails on `http://127.0.0.1:4173` with `bad_signature`.

The server picks the scheme in this order.

1. The first `X-Forwarded-Proto` value, when it is `http` or `https`.
2. `https`, when the request URL is `https`.
3. `https`, when the host matches `NOSTR_SCHEDULER_PUBLIC_HOST`.
4. `http` in every other case.

An `https` URL omits port 443.

## Tenancy

Tenancy is off unless `NOSTR_SCHEDULER_TENANCY` is `on`. The data root is `./data` unless `NOSTR_SCHEDULER_DATA` is set. Off stores files in the data root. On stores a bot's files in `tenants/<id>` under the data root. Set `NOSTR_SCHEDULER_TENANT_ID` to pin the process data directory to that tenant. Leave it unset and the process uses the data root for accounts, the page, and the publisher. A bot token still opens `tenants/<id>`. The account plan is in the [multi-tenant plan](plans/saas-multitenant.md).

Bot tokens are rows in `accounts.sqlite`. Mint one from Team after sign-in. The response includes the secret once, and the file keeps a salted scrypt hash. `POST /mcp` requires `Authorization: Bearer` when tenancy is on, and when `NOSTR_SCHEDULER_MCP_REQUIRE_TOKEN=1`. The token selects that account's data directory. With tenancy off and the flag unset, loopback `/mcp` accepts a call with no bearer token. A session cookie does not authorize `/mcp` when a token is required.

`NOSTR_SCHEDULER_PUBLIC_HOST` is a hostname allowlist. The process still binds `127.0.0.1`. A request whose `Host` is that name is accepted. Any other non-loopback `Host` is rejected. When the variable is set, startup requires `NOSTR_SCHEDULER_KEK`. When `NOSTR_SCHEDULER_MCP_CONNECT` is empty, Team reports `https://<host>/mcp`.

## Billing

Leave `NOSTR_SCHEDULER_LNBITS_URL` and `NOSTR_SCHEDULER_LNBITS_ADMIN_KEY` unset for local use. The server then uses NullBilling, and a new account is active.

Set both variables to require a signup invoice. The key variable accepts the LNbits admin key or the invoice key. `NOSTR_SCHEDULER_PRICE_SATS` is the amount in sats. The default is 2100.

`GET /api/billing` returns the status and the price. An unpaid account also gets the current invoice. `POST /api/billing/invoice` stores one invoice. A later call returns that same invoice. `POST /api/billing/check` asks LNbits whether it is paid. A paid invoice sets the account active. A later check stays active and does not ask LNbits again. There is no billing webhook.

An unpaid account can sign in. It cannot mint a bot token. `POST /mcp` still answers `initialize` and `tools/list`. `tools/call` returns the error `unpaid` until an account for that tenant is active.

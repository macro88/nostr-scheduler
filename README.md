# nostr-scheduler

A local composer and scheduler for Nostr. Suggesters propose posts against a criteria file you edit. You review those suggestions and sign them with your own signer. The app stores the signed events and broadcasts each one at its `created_at`, never earlier.

It runs on your machine. If the machine is asleep or offline at fire time, the post does not go out on time. See [Safety defaults](#safety-defaults).

## Zero custody

This app never sees, asks for, or stores an `nsec`. There is no environment variable for an account secret, and no fallback that loads one.

You sign with a signer you already use.

- NIP-07 in the browser, through a page the app serves on `127.0.0.1`
- NIP-46 bunker, for example Amber or Hypergolic
- NIP-55 on Android. A desktop process cannot send Android intents. On a desktop the app tells you to use the bunker path instead

A mock signer exists for tests and the local demo only. It generates a throwaway key in memory and will not attach to a profile outside test or demo mode. The demo does not keep that key on disk.

A bunker connection keeps a session key so it can talk to the bunker. That key is not an `nsec`. It cannot sign a post by itself. It can only ask the bunker to sign. The connect request asks for `sign_event` on kind 1 and on the login challenge, kind 27235. It does not ask for encrypt or decrypt permission. A bunker that already granted kind 1 only needs a fresh pair before it can sign a login.

Sign-in and profile linking sign this kind 27235 event. The tags, the 5-minute window, and the verify URL are in [Login and profile links](docs/architecture.md#login-and-profile-links).

By default the session key is stored in the OS keychain: macOS Keychain, Secret Service on Linux, or Windows Credential Manager. If no keychain is available, pairing stops. Pass `--allow-file-session`, or set `NOSTR_SCHEDULER_ALLOW_FILE_SESSION=1`, to store it in `data/nip46/client.json` with mode `0600` instead. The app prints a warning when it does that. When `client.json` is plaintext, anyone who can read it can ask the bunker for signatures within the permissions the bunker granted.

Set `NOSTR_SCHEDULER_KEK` to encrypt `profiles.yaml` and `client.json`. Use 64 hex characters or base64 for a 32-byte key. Leave it unset to keep those files plaintext. That is the local default. The byte layout is in [Encryption at rest](docs/architecture.md#encryption-at-rest).

An existing `client.json` is copied into the keychain and then deleted.

Leave per-request approval on in Amber or Hypergolic. The session key is then not enough on its own. The bunker still asks you before each signature.

`node src/cli/main.ts disconnect` removes the session key from the keychain and deletes `client.json`.

`pnpm custody:check` fails if account-secret handling appears outside the mock signer. The bunker session module is the only other file allowed to hold a connection key, and it still cannot mention an `nsec`.

## Setup

You need Node 22 or newer and pnpm 10.

```bash
git clone https://github.com/macro88/nostr-scheduler.git
cd nostr-scheduler
pnpm install
```

Add a profile in `data/profiles.yaml` with its `npub`, signer kind, relay list, and suggester id. Omit `criteria_path` when the profile is only for notes you write yourself. A suggester needs a criteria file: copy `examples/criteria/example-profile.md`, edit it, and set `criteria_path`. The format is described in `CRITERIA-FORMAT.md`.

```yaml
profiles:
  - id: example
    label: Example
    npub: npub1...
    pubkey: "<64 lowercase hex characters>"
    suggester_id: example-suggester
    signer:
      kind: nip07
    relays:
      - ws://127.0.0.1:7777
    read_nip65: false
    allow_public_relays: false
    criteria_path: criteria/example.md
```

Do not put an `nsec` in any config file. `read_nip65` defaults to false when omitted. A relay that is not on the loopback interface is not used for publishing until that profile sets `allow_public_relays: true`. See [Profiles](#profiles).

## Run on this machine

`docker-compose.yml` is for OrbStack or Linux host networking. The server binds to `127.0.0.1`, and host networking makes that address this machine. For a VPS, use [Hosted](#hosted).

```bash
docker compose up -d --build
```

The UI is `http://127.0.0.1:4173`. MCP for bots is `http://127.0.0.1:4173/mcp`. Send one JSON-RPC object as POST. Loopback accepts that POST with no bearer token. Set `NOSTR_SCHEDULER_MCP_REQUIRE_TOKEN=1` when a tunnel should require a bot token. `docker-compose.yml` leaves the flag unset, so OrbStack team MCP stays open.

Stdio MCP on the host is still `node src/cli/main.ts mcp --data data`.

The bunker session file is inside `data/nip46`. When that file is plaintext, anyone who can read it can ask the bunker to sign. `docker-compose.yml` does not set `NOSTR_SCHEDULER_KEK`, so the file stays plaintext. Scheduled notes go out only while this container is running.

## Hosted

A Grok Bot on another machine uses this path. The connector is Remote HTTPS. The bot sends `Authorization: Bearer <token>` to `https://<host>/mcp`.

Do not use Always-allow. Do not run the bot through a shell on your laptop. Do not give the bot `http://127.0.0.1`.

`docker-compose.yml` is the laptop file. It stays on loopback. `docker-compose.public.yml` is the VPS file. Caddy listens on ports 80 and 443. The app keeps listening on `127.0.0.1:4173`.

Do these steps on the VPS.

1. Point a DNS name at the VPS. Open ports 80 and 443. Leave port 4173 closed.
2. Copy the env template.

```bash
cp .env.public.example .env.public
```

3. Edit `.env.public`. Set `NOSTR_SCHEDULER_PUBLIC_HOST` to the DNS name, with no scheme and no path. Set `NOSTR_SCHEDULER_KEK` to 32 bytes, as 64 hex characters or as base64. The process exits when the public host is set and that key is missing or malformed.
4. Set `NOSTR_SCHEDULER_LNBITS_URL` and `NOSTR_SCHEDULER_LNBITS_ADMIN_KEY` together before anyone else signs up. The key can be the LNbits invoice key. `NOSTR_SCHEDULER_PRICE_SATS` defaults to 2100. Leave both LNbits variables empty while you check the host yourself. Empty means a new account is active without an invoice.
5. Start the stack.

```bash
docker compose --env-file .env.public -f docker-compose.public.yml up -d --build
```

6. Open `https://<host>/`. Sign in with a browser extension, or let Amber scan the Nostr Connect code. Pay the invoice when LNbits is set. Open Team. Mint a bot token. The page shows the secret once.
7. In the Grok Bot connector, choose Remote HTTPS. Set the URL to the value Team shows. That value is `https://<host>/mcp` when `NOSTR_SCHEDULER_MCP_CONNECT` is empty. Send the header `Authorization: Bearer <token>`.

`docker-compose.public.yml` sets `NOSTR_SCHEDULER_TENANCY=on`, so `POST /mcp` requires that bearer token. A browser session does not authorize `/mcp`. Leave `NOSTR_SCHEDULER_MCP_REQUIRE_TOKEN` unset here. That variable is for a loopback process that should still require a token.

Leave `NOSTR_SCHEDULER_TENANT_ID` unset. Accounts, the page, and the publisher use `/data`. A bot token reads `/data/tenants/<tenantId>/`. After you save a profile, copy `profiles.yaml` and the criteria file it names into that directory. Read `tenantId` from `GET /api/auth/session`.

`docker-compose.public.yml` sets `NOSTR_SCHEDULER_ALLOW_FILE_SESSION=1` because the container has no OS keychain. The platform key encrypts `profiles.yaml` and `client.json`.

`Caddyfile` is the TLS config. Caddy obtains a certificate for `NOSTR_SCHEDULER_PUBLIC_HOST`. Certificate data stays in the `caddy_certs` volume.

## Profiles

Profiles live in `data/profiles.yaml`. The app reads and writes that file, so a profile you add in the page is the same profile the CLI sees. The HTTP API binds to `127.0.0.1` only.

`GET /api/profiles` lists profiles. `POST /api/profiles` creates one. `PATCH /api/profiles/:id` updates one. `DELETE /api/profiles/:id` removes one. A delete discards queued and signed notes for that profile on this machine. It does not send them.

Send an `npub`. The server derives the hex pubkey and stores it. A hex pubkey in the `npub` field is rejected. Any field that contains `nsec1` is rejected before it is validated or stored, and the value is not written to the file or to the error.

`read_nip65` defaults to false. The NIP-65 switch says that turning it on contacts public relays.

`allow_public_relays` defaults to false. Loopback publish relays (`ws://127.0.0.1`, `ws://localhost`, `ws://[::1]`, any port, and the `wss` forms of those hosts) are used. Any other publish relay is kept in the file and flagged, and the publisher does not use it, until `allow_public_relays` is true. A hand-edited public relay with the flag omitted or false is treated the same way.

A relay named inside a `bunker://` link is only the NIP-46 channel. It is not a publish relay, and it is not subject to the public-relay flag. Responses show that link as `bunker://` plus a shortened pubkey. The secret stays in the file and is not returned.

A profile can be saved with no criteria file. The first run asks for a profile name, an npub, and a signing method, then saves. It does not ask for a criteria path. A note you write and schedule is manual: it does not read a criteria file, it does not copy the example, and it does not write suggester feedback. Save without scheduling stores that note as a draft. It is not approved and it is not sent. Schedule is a separate action. A suggester still needs a real criteria file. When `criteria_path` is set, it has to resolve inside the data directory, the file has to exist, and its `profile_id` has to match that profile. A missing or mismatched file stops a suggestion. The error names the file. It does not leave the suggestion approved, and it does not publish the note. A profile whose configured criteria file is missing or does not match can be repaired from Compose. Until that repair is saved, the server refuses to schedule the note or to approve a saved draft. Saving the draft still works. Repair profile is the accent action, and Schedule stays disabled. Saving the repair does not schedule the note. Repair keeps the note and the time on the page, leaves any existing criteria file as it is, and does not schedule the note.

The note in the Compose box stays for this visit. Unsaved text is lost on reload. Save it to keep it in Queue. A draft that was saved stays in the queue until you schedule it. The page does not sign or publish on its own. The time on the button is this browser's local zone. That zone is named once beside the time, in the picker, in the queue, and in the schedule confirmation. UTC is shown as UTC. Another zone is shown once, with its offset. The confirmation says the note was scheduled on this device. It does not mean a relay accepted it. While the request is still open, the page says it is scheduling that note. That sentence is not a deadline, and it does not change into an unconfirmed result on its own. If the response is lost, the note and the time stay, and the page says the schedule is not confirmed yet. The next explicit attempt uses that same schedule id. A missing queue row is not treated as proof that the first request can no longer be stored, and the page does not send a second note. A note that is stored and not yet signed says Awaiting signature. Queued means it is signed and waiting for its time. Sent means a relay accepted it.

On an HTTP page, a browser extension that only runs on HTTPS will not appear. The page says so. It does not start an HTTPS server.

The feedback file and the note row are not one atomic commit. That is a documented limitation, not a guarantee that the two stores commit together. A process crash after the feedback line is written and before the note row commits can leave that line in place. An in-process failure after that write rolls the file back with the note. Approving, rejecting, or marking that same note missed again does not add a second line. A queued note that is already signed can still be marked missed when the criteria file is gone. A note that is not yet due stays queued.

`pnpm demo:local` checks the local path. It uses the mock signer and a relay on `127.0.0.1`. The summary lines `sent-on-relay`, `future-on-relay`, and `missed-on-relay` are the relay read-back. The demo criteria file uses the demo profile id. Do not point that command at a public relay.

If a profile already lists a public relay and does not set `allow_public_relays: true`, that relay is no longer used for publishing. Set the flag to keep using it.

Check a criteria file with:

```bash
pnpm criteria:validate
```

Review commands, from `data/` as the default directory:

```bash
node src/cli/main.ts status
node src/cli/main.ts approve <id>
node src/cli/main.ts reject <id> --reason "..."
node src/cli/main.ts edit <id> --content "..."
node src/cli/main.ts sign
node src/cli/main.ts publish
node src/cli/main.ts research scan [profile]
node src/cli/main.ts mcp
node src/cli/main.ts disconnect
```

`sign` signs every approved item, root first for a thread, then queues the signed events. `publish` sends due events and will not send early. `publish --watch` repeats that check once a second. `mcp` speaks newline-delimited JSON-RPC on standard input. `research scan` reads `data/watch/<profile-id>.txt` and stores outlier hits. The file lists one public npub per line. Blank lines and `#` comments are ignored. The scan uses that profile's configured relays. It does not approve or sign.

## Local UI

`pnpm ui` builds the React app and serves it with the API on `127.0.0.1:4173`. The page talks only to that process. That process also accepts JSON-RPC POST at `/mcp`. The CLI still speaks MCP on standard input.

The interface uses the shared Nostr theme from `@macro88/theme-nostr` for unbranded components. This app then loads `web/src/theme/brand.css`, which replaces that theme's role colours, radii, and font roles. `data-theme="nostr"` stays so the published theme's structure still applies. The file is an app overlay. It does not republish `@macro88/theme-nostr`. Accent foreground and the accent status foreground stay on the published theme. Atkinson Hyperlegible is self-hosted for interface text and notes. Copyable values, such as a bunker link, use IBM Plex Mono. Light is the default. Dark follows the system, and the header switches `data-scheme` on the document. The font licence is `web/src/theme/fonts/AtkinsonHyperlegible-OFL.txt`. The writing sizes, the 44px kind and date targets, and the footer alignment live in `web/src/theme/layout.css`. On a narrow window the Upcoming column uses the writing column's width, so the heading, the queue link, and the rule stay inside that column while a long note wraps.

## Design system

The screen uses `@macro88/tokens`, `@macro88/motion`, `@macro88/ui`, and `@macro88/theme-nostr` at v0.3.0. Those packages are not on npm. `package.json` points each one at its tarball on the GitHub release. `pnpm-workspace.yaml` overrides every `@macro88` package to that same tarball, so pnpm does not look for them on npm. The four packages stay on one version.

Before you install a release, check each tarball against `SHA256SUMS` on that release.

To bump the design system, replace each tarball URL in both files, check the new checksums, then run `pnpm install` and commit the lockfile. The stylesheet order and the `data-theme="nostr"` attribute are described in that release's INSTALL.md.

The inbox lists suggestions for the selected profile. Approve, edit, or reject them there. The board lists saved drafts and approved notes for that profile. A draft whose text is under 40 characters sits in Rough ideas. Any other draft sits in Writing. Moving a writing note to Ready approves it. The board does not sign, discard, or publish. A rejection is written to that profile's feedback file after a short undo. Compose schedules a note, a thread, or a reply, then clears the editor. The queue shows the week or the day, with the current time marked. An unsigned time can move. A signed time is frozen, and removing a signed or queued item asks you to confirm over the rest of the page.

Times use British English and a 24-hour clock, for example Wed 11 Nov, 14:30. The schedule control is that same form, not the browser's time field. Keys 1 to 9 switch sections: Inbox, Compose, Board, Queue, Log, Sign, Outliers, Research, and Performance. Lookup and Team have no single-key shortcut. Team is the last item under More. Paste a public npub on Lookup to see that author's public posting patterns. Lookup does not save a draft. Outliers lists public notes whose engagement is at least twice the mean of that author's other recent notes. Choosing a row shows the author, the multiplier, and the note. Approval stays on Inbox. Research keeps the source read-only. Save to drafts stores a manual draft. Schedule and sign stay on Compose and Sign. In the inbox, J and K to move, A to approve, E to edit, R to reject. Control or Command and Enter schedules from the editor. Escape closes a panel. Single-key shortcuts can be turned off, and the choice is kept in this browser.

If a change fails, the page says what to do next. The technical detail stays behind a disclosure. Signing says how far through a batch you are only when more than one note is being signed.

Signing uses the browser signer on this page, or a paired bunker. The page asks `window.nostr` to sign only after you choose Sign. A NIP-07 extension may attach that object after the page is interactive, so the click reads it again after a short wait. It does not replace the extension's own property. If it never appears, the page says no browser signer is available. If the object is present but cannot sign, or the signer refuses, the page says that instead. A signature for a different public key is not submitted. Threads are signed root first. The bunker session stays in the OS keychain. The pairing code stays hidden until you ask for it. Test and demo runs keep that session in memory so they do not need a keychain.

## Demo with a mock signer and a local relay

This path uses a throwaway key and an in-process relay. It does not touch a real identity and it does not connect to a public relay.

```bash
pnpm install
pnpm demo:local
```

The demo resets `data/demo` on every run. It drives a clock so you can see three outcomes without waiting.

1. The local relay listens on `127.0.0.1`.
2. Three notes are suggested from the example criteria, approved, and signed with `created_at` set to each fire time.
3. The note inside the catch-up window is published. `sent-on-relay yes`.
4. A later note stays queued. `future-on-relay no`.
5. A note outside the catch-up window is marked missed and is not sent. `missed-on-relay no`.

A second run is safe. It clears the demo directory and produces a new event id.

`pnpm demo:harness` signs one kind-1 note, publishes it to the local relay, and reads it back. It prints `accepted <id>` and `read <id>`.

The browser checks use that same mock signer and the loopback relay. Run `pnpm exec playwright install chromium`, then `pnpm test:e2e`. Compose stays in the page, so an approved note is also in the queue. A sign check reads the sign list. On this HTTP page, a missing browser signer reports that an HTTPS-only extension will not appear.

## Writing workspace

Compose is a writing column with the note, the time, and Schedule. On a wide window, Upcoming lists each note under its time, with the status on the line below. On a narrow window that list becomes one summary of the next note. View queue opens the queue.

The week board keeps each note at its recorded time. When several notes would cover one another, the board shows how many share that stretch, and the same notes are listed underneath with their own times, excerpts, and statuses.

To look at that page locally, use a fresh directory and the loopback server. It does not sign or publish.

```bash
mkdir -p /tmp/nostr-scheduler-fresh
printf 'profiles: []\n' > /tmp/nostr-scheduler-fresh/profiles.yaml
NOSTR_SCHEDULER_MODE=test NOSTR_SCHEDULER_DATA=/tmp/nostr-scheduler-fresh PORT=4173 pnpm ui
```

Open `http://127.0.0.1:4173/`. Create a profile with a public npub and the browser-extension signer. No relay is required to write and schedule a local note.

## Local relay

`pnpm relay:local` starts that same in-memory relay and leaves it running until Ctrl-C. It listens only on `127.0.0.1:7777`. It is a loopback test relay, and it never forwards an event to a real relay.

```bash
pnpm relay:local
```

The process prints `relay ws://127.0.0.1:7777`. Add that URL under Relays on the profile setup page.

```yaml
    relays:
      - ws://127.0.0.1:7777
```

Each accepted event prints one line with its id, kind, and `created_at`. The note text is not printed. Events stay in memory and are lost when the process stops.

Change the port with `--port` or `NOSTR_SCHEDULER_RELAY_PORT`. The host stays `127.0.0.1`.

## Safety defaults

These are the v1 defaults. They are also listed in `DEFAULTS.md`.

- Catch-up window: 15 minutes (`NOSTR_SCHEDULER_CATCH_UP_SECONDS`). If the machine wakes 15 minutes or less after `created_at`, the publisher sends the event. If it is later than that, the event is marked missed and is not sent. Suggest it again and sign it with a new time. The old signed payload is not reused.
- Sign-ahead horizon: 7 days (`NOSTR_SCHEDULER_SIGN_AHEAD_SECONDS`). Signing refuses a `created_at` further ahead than that, and refuses a `created_at` in the past.
- Relays: each profile has a configured list. Reading that profile's NIP-65 list and merging write relays is optional and off by default. If that fetch fails, the configured list is used alone.
- Suggesters talk to the app over the local MCP server. The app does not embed a model and does not start a suggester of its own.
- MCP tools: `list_profiles`, `get_criteria`, `get_thread_context`, `suggest_post`, `list_queue`, `get_team`, `report_status`, `research_scan`. There is no signing tool and no publishing tool. `research_scan` takes a profile id, reads that profile's watch list, and stores outlier hits. A missing watch list returns waiting. It does not approve or sign.
- HTTP listeners bind `127.0.0.1` only. On a VPS, Caddy accepts 443 and proxies to that bind. See [Hosted](#hosted).
- A signed event is frozen. To change the text or the time, discard it and sign again.
- The publisher never sends an event before its `created_at`.
- An item is marked sent when at least one target relay accepts it. Other relays are retried with backoff until the catch-up window ends. If none accept, the item is failed.
- Test and demo modes refuse any relay that is not on the loopback interface.
- Thread fire times must increase. Replies are signed after the root, because the root id has to exist first. The publisher sends the root first.

## Private key paste guard

If a note's text contains `nsec1` anywhere, in any case, the composer will not queue it. The same check refuses a draft, a suggestion, or an edit at the API, refuses `suggest_post`, and refuses to ask the signer. A thread is blocked when any post matches, including text inside a URL or another word. The marker does not have to be a valid key. The warning tells you to remove it and never repeats the pasted text.

## MCP

Start `node src/cli/main.ts mcp` and point a local MCP client at that process over standard input. Post the same JSON-RPC to `http://127.0.0.1:4173/mcp` when the app is already running. A suggester can list profiles, read criteria and the decision log, read thread context, submit a suggestion, and inspect the queue. It cannot sign or publish.

A Grok Bot on another machine uses Remote HTTPS. Set `NOSTR_SCHEDULER_MCP_CONNECT` to `https://<host>/mcp`, or set `NOSTR_SCHEDULER_PUBLIC_HOST` and leave the connect variable empty. Team then shows `https://<host>/mcp`. The connector sends `Authorization: Bearer <token>`. Mint the token on Team after you sign in. The page shows the secret once, in a field you can copy. The server stores a salted scrypt hash. The VPS steps are in [Hosted](#hosted).

With tenancy off, loopback `POST /mcp` still accepts a call that has no bearer token. That is the OrbStack default. Set `NOSTR_SCHEDULER_MCP_REQUIRE_TOKEN=1` to require a bearer token, including a tunnel to this laptop. A browser session cookie does not authorize `/mcp` when a token is required. With tenancy on, `POST /mcp` always requires a bearer token, and the token selects that account's data directory.

## Lightning signup

Leave `NOSTR_SCHEDULER_LNBITS_URL` and `NOSTR_SCHEDULER_LNBITS_ADMIN_KEY` unset on a laptop. Accounts stay active, and you can mint a bot token.

Set both when a new account must pay before it can mint a bot. The key can be the LNbits invoice key. `NOSTR_SCHEDULER_PRICE_SATS` defaults to 2100.

After sign-in, an unpaid account sees the invoice and **Check payment**. A paid check sets the account active. Checking again stays active. `tools/call` on `/mcp` returns `unpaid` until then. `initialize` and `tools/list` still respond.

`get_team` returns the team contract for one profile. The same document is `GET /api/team?profileId=`. It names four roles, the tools each role may call, and the jobs that stay with you. `report_status` appends one line to that role's card. A repeated line updates the time and does not add a second row. Neither tool approves, signs, or publishes. The Team screen shows the cards. A role that stays on Working with no new line for 15 minutes is marked quiet.

`suggest_post` stores a suggestion. The suggester id has to match the one on the profile. A rationale can include a tag, such as `#morning`. The inbox puts those suggestions in the morning pack. A suggestion with no tag stays in the inbox and groups by the day it was created. A brief is a research record. The inbox can show it, and it cannot be approved until it is remixed into a suggestion or a draft.

## Future work

If retracting a sent note is ever added, the UI calls it a deletion request.

# Multi-tenant SaaS plan for nostr-scheduler

Goal: operators and their Grok Bot teams reach a hosted nostr-scheduler without laptop shell approvals, while each account’s data stays segregated, encrypted at rest, and gated by sats. Zero custody of an account `nsec` stays absolute. Humans still sign. The server still never early-publishes.

This plan is the delivery checklist. Phase work lands as the PRs below. Local OrbStack single-user mode remains supported.

## What changes for the user

1. Sign in by proving control of a master `npub` (challenge + signature). No `nsec` upload.
2. Pay a Lightning invoice in sats to activate the account (spam gate).
3. Add profile `npub`s under that account. Each profile keeps its own queue, criteria, relays, and bunker link.
4. Mint bot tokens for MCP. Grok Bots call `https://<host>/mcp` with a bearer token. No Mac shell.
5. Sign with Amber/bunker as today. The host asks the bunker to sign. It never holds the account key.

## Settled architecture (judgments locked)

### Why not E2E-encrypt everything with the Nostr key

Remote MCP and the publisher must read queue rows, criteria, and team status on the server. If only the holder of the `nsec` can decrypt, cloud Grok Bots and the catch-up publisher cannot run unattended. Measured conflict with the Grok Bot feedback.

**Choice.** Envelope encryption at rest. One data-encryption key (DEK) per tenant. DEKs wrapped by a platform key-encryption key (KEK) in the host’s secret store (env / file / KMS later). The server decrypts in process to serve UI, MCP, and publish. The server still never stores an `nsec`.

**Optional later.** Client-side encryption for a vault of personal notes the server must not read. Out of scope for the team loop.

### Auth and tenancy data shape

```
TenantId        brand string
Account         { tenantId, masterNpub, masterPubkey, createdAt, billing }
ProfileLink     { tenantId, profileId, npub, pubkey, role: owner|member }
BotCredential   { tenantId, id, label, tokenHash, scopes, createdAt, revokedAt? }
TenantSecrets   { tenantId, wrappedDek }   // AES-GCM DEK wrapped by platform KEK
TenantDataDir   data/tenants/<tenantId>/   // profiles.yaml, sqlite, criteria, nip46, watch
```

- **Master key** = account `npub`. Sign-in is a NIP-98 kind 27235 event, checked against the master pubkey. See [Login and profile links](../architecture.md#login-and-profile-links).
- **Profiles** = additional `npub`s linked after signup by a signed statement from the master key (or an interactive bunker proof). Same WorkStore shape as today, under the tenant data dir.
- **Bot tokens** = high-entropy bearer secrets shown once. Store only a hash (scrypt/argon2id). Scopes: `mcp` only for v1. Revocable.
- **Local mode** = no tenants table. Existing `./data` keeps working when `NOSTR_SCHEDULER_MODE` is unset and `NOSTR_SCHEDULER_TENANCY=off` (default for OrbStack compose).

### Custody (unchanged product law)

- No type holds an account `nsec`.
- Mock signer stays test/demo only.
- Bunker session keys stay per-tenant under `data/tenants/<id>/nip46/` with file session allowed on the host (`NOSTR_SCHEDULER_ALLOW_FILE_SESSION=1`).
- MCP tool names still must not contain `sign` or `publish`.
- Publisher still refuses early send.

### Billing (sats)

- Provider: **LNbits** (self-hostable) behind an adapter interface `LightningBilling`.
- Flow: create account → unpaid → invoice → paid webhook/poll → `billing.status = active`.
- Unpaid accounts may complete master-key challenge and see a pay wall. They cannot mint bot tokens, call MCP write tools, or schedule.
- Amount and renewals are config (`NOSTR_SCHEDULER_PRICE_SATS`, period days). Default: one-time activation invoice for v1 (simpler than subscriptions). Renew later as PR-H.

### Network

- Production bind: `0.0.0.0` behind TLS terminator (Caddy/nginx). App still rejects non-loopback `Host` unless `NOSTR_SCHEDULER_PUBLIC_HOST` matches.
- MCP: `POST /mcp` requires `Authorization: Bearer <bot-token>` in tenancy-on mode. Loopback cookie session still used for the browser UI after Nostr login.
- Scout scan: add MCP tool `research_scan` (read/write research store only) so remote scouts do not need CLI or shell. Same custody rules. Command line scan remains for local operators.

### Grok Bot connector

Connectors use **Remote HTTPS** → `https://<public-host>/mcp` plus header `Authorization: Bearer <token>`. No laptop execution. No “Always allow” shell.

## PR landing order

```
PR-A  tenancy scaffold + data roots     (trunk)       ✓ in working tree
PR-B  Nostr challenge login + sessions  (after A)     ✓ in working tree
PR-C  bot tokens + authenticated MCP    (after B)     ✓ in working tree  ← unblocks Grok Bots
PR-D  envelope encryption at rest       (after A)     ✓ in working tree
PR-E  Lightning signup gate (LNbits)    (after B)     ✓ in working tree
PR-F  multi-profile link under account  (after B)     ✓ in working tree
PR-G  research_scan MCP tool            (after C)     ✓ in working tree
PR-H  public host compose + docs        (after C)     ✓ in working tree
PR-I  billing renewals / plans          (later)
```
Uncommitted on main until split into review PRs. Review-gated before merge: B, C, D, E.

Independent from trunk after A’s types land: none that touch `createApp` without A. B and D can parallel once A merges if D only wraps store open/close. Serialize shared writes to `src/http/app.ts` and `src/http/security.ts`.

Review-gated (operator review before merge): **PR-B**, **PR-C**, **PR-D**, **PR-E**.

## Hard gates on every PR

- [ ] `pnpm custody:check` passes
- [ ] MCP tool names still match `MCP_TOOL_NAMES` and contain no `sign` or `publish`
- [ ] Publisher still refuses early send (demo `future-on-relay no`)
- [ ] No account `nsec` in types, logs, or API bodies
- [ ] Tenant A cannot read tenant B’s files or rows (explicit test)

---

## PR-A. Tenancy scaffold and data roots

Depends on: nothing (branch from main)

Files it may touch:

- `src/domain/tenant.ts` (new brands + types)
- `src/tenancy/` (resolve data dir, single-user vs multi)
- `src/http/app.ts`, `src/http/serve.ts` (wire dataDir from tenant resolver)
- `test/tenancy.test.ts`
- docs/architecture.md (short pointer)

One change: every store opens under a resolved `dataDir`. Tenancy-off keeps `./data`. Tenancy-on uses `data/tenants/<tenantId>/`. No auth yet. No encryption yet.

Result you see: existing OrbStack compose still serves `http://127.0.0.1:4173` on the same data. Unit test creates two tenant dirs and proves paths do not overlap.

Verification:

- [ ] Unit: `resolveDataDir({ tenancy: "off" })` → configured data path; `tenancy: "on", tenantId` → `.../tenants/<id>` and rejects path escape
- [ ] Live: `docker compose up` still returns 200 on `/` with existing profile
- [ ] Perf: resolveDataDir under 1 ms for 1k calls (fail above 5 ms)

---

## PR-B. Nostr challenge login and browser sessions

Depends on: PR-A

Files it may touch:

- `src/auth/challenge.ts`, `src/auth/nip98.ts` (or equivalent)
- `src/http/security.ts`, `src/http/app.ts`
- `web/src` login screen
- `src/accounts/store.ts` (accounts sqlite)
- tests + e2e login happy path

One change: `POST /api/auth/challenge` returns a kind 27235 event with empty content. `POST /api/auth/verify` checks that proof, loads or creates the account, and sets the session cookie. The page signs with NIP-07 or a bunker. See [Login and profile links](../architecture.md#login-and-profile-links).

Result you see: browser logs in with npub proof. Session cookie gates `/api/*` writes as today.

Verification:

- [ ] Unit: wrong signature rejected; replayed challenge rejected; valid signature creates session
- [ ] Live: login with mock/test signer; `GET /api/profiles` works; logged-out write returns 403
- [ ] Perf: verify under 50 ms local without relay (fail above 200 ms)

Review-gated: yes.

---

## PR-C. Bot tokens and authenticated MCP

Depends on: PR-B

Files it may touch:

- `src/accounts/bots.ts`
- `src/http/app.ts` (`POST /mcp` auth)
- `src/http/security.ts`
- UI: mint/revoke bot token (show once)
- `test/mcp-auth.test.ts`
- README connector section

One change: account mints a bot bearer token (mcp scope). `POST /mcp` in tenancy-on requires that header, resolves tenant, uses that tenant’s dataDir and stores. Cookie session alone is not enough for `/mcp` in tenancy-on. Tenancy-off keeps today’s loopback MCP for OrbStack.

Result you see: `curl -H "Authorization: Bearer …" https://host/mcp` runs `get_team`. Wrong token → 401. Other tenant’s token cannot read this tenant.

Verification:

- [ ] Unit: hash verify; revoke blocks; cross-tenant token fails path isolation
- [ ] Live: mint token in UI; Grok-shaped curl initialize + get_team + report_status without shell on a second machine against a tunneled host
- [ ] Perf: MCP initialize under 20 ms local after auth (fail above 100 ms)

Review-gated: yes.

**This PR unblocks Grok Bots** once the host is reachable over HTTPS (PR-H or a temporary tunnel).

---

## PR-D. Envelope encryption at rest

Depends on: PR-A (can land after A; coordinate with C on store open)

Files it may touch:

- `src/crypto/envelope.ts`
- store open paths (sqlite files as opaque blobs vs SQLCipher-style)
- migrate existing plaintext tenant dirs once

One change: tenant DEK wraps file payloads or uses SQLCipher/app-level page encryption for `app.sqlite`, `team.sqlite`, `research.sqlite`, and `profiles.yaml`. Platform KEK from `NOSTR_SCHEDULER_KEK`. Fresh tenants encrypt from birth. Migration encrypts local import on first tenancy-on boot.

**Pragmatic v1 choice:** encrypt `profiles.yaml` (includes bunker URI secrets) and `nip46/client.json` with the DEK first; sqlite follows in the same PR if cost is low, else PR-D2.

Result you see: disk bytes for bunker material are not plaintext. Process still serves MCP after decrypt in memory.

Verification:

- [ ] Unit: round-trip encrypt/decrypt; wrong KEK fails; two tenants different DEKs
- [ ] Live: stop server, confirm bunker file is not plaintext `bunker://` on disk; start; login and pair still work
- [ ] Perf: open tenant stores within 2× plaintext open (fail above 5×)

Review-gated: yes.

---

## PR-E. Lightning signup gate (LNbits)

Depends on: PR-B

Files it may touch:

- `src/billing/lnbits.ts`, `src/billing/types.ts`
- auth verify → unpaid state
- webhook route + poll fallback
- pay wall UI

One change: new accounts are `billing: unpaid` until LNbits invoice is paid. Bot mint and MCP writes require `active`.

Result you see: after Nostr login, pay sats → account active → mint bot token.

Verification:

- [ ] Unit: adapter fake; unpaid rejects mint; paid webhook activates once (idempotent)
- [ ] Live: testnet/regtest or LNbits fake; invoice pays; MCP write works
- [ ] Perf: invoice create under 500 ms against local LNbits (fail above 2 s)

Review-gated: yes.

---

## PR-F. Multi-profile under one account

Depends on: PR-B

Files it may touch:

- accounts store link table
- profile create gated to tenant
- UI profile switcher already exists; bind to linked npubs

One change: master account can link additional profile npubs (signed proof). Data for each profile stays in the same tenant dir as today’s multi-profile `profiles.yaml`, owned by that tenant.

Result you see: one login, several profiles, same as local multi-profile but account-bound.

Verification:

- [ ] Unit: link requires valid signature; unlink revokes access
- [ ] Live: two profiles under one account; switch; queues stay separate by profileId
- [ ] Perf: n/a beyond existing profile list

---

## PR-G. `research_scan` MCP tool

Depends on: PR-C

Files it may touch:

- `src/mcp/server.ts`, domain MCP_TOOL_NAMES
- scout role tools list in `src/domain/team.ts`
- tests for tool list drift

One change: scout calls `research_scan` over MCP instead of CLI. No shell.

Result you see: remote scout reports scan summary via `report_status` after tool call.

Verification:

- [ ] Unit: tool list includes research_scan; still no sign/publish names; empty watch → structured waiting result
- [ ] Live: bot token + research_scan on fixture watch list
- [ ] Perf: scan of 0 authors under 100 ms (fail above 1 s)

---

## PR-H. Public host compose and operator docs

Depends on: PR-C; prefers PR-E

Files it may touch:

- `docker-compose.yml` / `docker-compose.public.yml`
- Caddyfile or nginx sample
- README “Hosted” section
- Team connect default `NOSTR_SCHEDULER_MCP_CONNECT=https://<host>/mcp`

One change: documented deploy on a VPS with TLS, KEK, LNbits URL, public host allowlist. OrbStack compose stays loopback for laptop-only.

Result you see: Grok Bot Remote HTTPS connector works with bearer header. No Mac approvals.

Verification:

- [ ] Live: deploy to staging host; connector initialize + get_team from Grok Bot
- [ ] Unit: n/a
- [ ] Perf: n/a

---

## PR-I. Billing renewals (later)

Depends on: PR-E

One change: expiry and renewal invoices. Out of scope for the first hosted cut.

---

## Out of scope

- Server-side holding of `nsec` or decrypt-via-nsec for all data
- Bot or MCP tools that approve, sign, or publish
- X / Grok posting, impressions, DM scrape
- Making the laptop bind publicly without TLS and bot auth
- “Always allow” shell for Grok local execution as the access path

## Unproven until a PR runs

- Exact LNbits webhook reliability on the chosen host
- Whether Grok Bot connector UI accepts custom Authorization headers (assumed yes from current Grok Bot MCP docs; if not, PR-C adds a query-token fallback used only over TLS and marked deprecated)
- SQLCipher vs app-level file encryption cost on SQLite under publish watch
- Migration of existing OrbStack `./data` into a tenant without downtime

## Operator go sequence

1. Ratify this plan (especially envelope encryption vs E2E, and LNbits).
2. Land PR-A → PR-B → PR-C on a branch stack.
3. Stand up a small VPS + TLS (or temporary Tailscale Funnel) for PR-C live proof with real Grok Bots.
4. PR-D and PR-E before inviting other humans.
5. PR-F/G/H as polish for multi-profile and scout.

## Immediate product answer to the Grok Bot feedback

The fix is **PR-C + public HTTPS**, not Always-allow shell and not exposing raw `127.0.0.1`. Bot tokens replace per-command laptop approval. Scout’s CLI gap is **PR-G**.

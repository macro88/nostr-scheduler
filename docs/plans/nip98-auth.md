# Plan: NIP-98 login and link proofs

Goal: account login and profile-link proofs use NIP-98 kind `27235` events, then mint the existing app session. Prefer the NIP when there is a choice.

Spec authority: [NIP-98](https://github.com/nostr-protocol/nips/blob/master/98.md) (draft). Session cookies after verify are app policy, not part of the NIP.

## Target shape

```ts
// Kind 27235 unsigned event the client (or bunker) signs
{
  kind: 27235,
  pubkey: <hex>,
  created_at: <unix>,
  content: "", // empty per NIP SHOULD
  tags: [
    ["u", "<absolute verify URL>"],      // MUST
    ["method", "POST"],                  // MUST
    ["challenge", "<challengeId>"],      // additional: replay binding (allowed by NIP MAY)
  ]
}
```

Canonical verify URLs (build from request Host / public host, https when TLS):

- Login: `http(s)://<host>/api/auth/verify`
- Link: `http(s)://<host>/api/profiles/links`

`created_at` / challenge TTL: keep 5 minutes as the documented “reasonable window” so Amber approval is usable. Note this in architecture docs (NIP suggests ~60s).

Verify accepts:

1. `Authorization: Nostr <base64(signed event JSON)>` on `POST /api/auth/verify` (strict NIP-98 wire form), and/or
2. JSON body `{ npub, challengeId, event }` where `event` is the full signed event (UI-friendly). Both paths validate the same NIP-98 rules.

`POST /api/auth/verify-bunker` stays: server asks bunker to sign the NIP-98 unsigned event, then mints the session. It does not invent a fake Authorization header to itself.

Delete in the same wave: custom `domain` / `nonce` tags and non-empty content dialect. No dual-write compatibility layer.

## Global constraints

- Zero custody: no nsec. Bunker URI still never stored from login.
- Do not commit unless the controller says so (working tree already holds uncommitted SaaS work).
- No AI attribution.
- Custody check must pass.
- Migrate callers then delete legacy challenge helpers in one wave.

## Tasks

### Task 1 — Challenge and verify core (NIP-98)

Files: `src/auth/challenge.ts`, `src/http/app.ts` (auth routes), `src/http/schema.ts`, `src/http/security.ts` if needed, `test/auth-challenge.test.ts`.

- Rebuild challenge issue + accept around NIP-98 tags and empty content.
- Challenge response includes `challengeId`, `verifyUrl`, `method`, and the unsigned event (or canonical message derived from it).
- Verify validates kind, window, exact `u`, `method`, challenge id binding, signature.
- Update unit tests first for the new contract; delete tests that only protect the old dialect.

### Task 2 — Clients and bunker path

Files: `web/src/login.tsx`, `web/src/link-profile.tsx`, verify-bunker branch in `src/http/app.ts`, any shared sign helper.

- Login and link UIs sign the NIP-98 event via extension or bunker field.
- Remove “custom challenge text” assumptions; use empty content.
- verify-bunker signs the same unsigned event shape.
- Focused tests + typecheck.

### Task 3 — Docs and live check

Files: `docs/architecture.md`, `README.md` (auth section only).

- Document NIP-98 login, verify URL canonicalization, 5-minute window rationale.
- Rebuild OrbStack; extension-less login still shows bunker controls; no old dialect strings.

## Out of scope

- Per-request NIP-98 on every API call (session remains after login).
- Changing bot bearer tokens for MCP.
- Re-pairing Amber in the user’s phone (operator action after deploy).

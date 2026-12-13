const LOGIN_KIND = 27235;

export type UnsignedAuthEvent = {
  readonly kind: typeof LOGIN_KIND;
  readonly pubkey: string;
  readonly created_at: number;
  readonly content: "";
  readonly tags: readonly [readonly ["u", string], readonly ["method", "POST"], readonly ["challenge", string]];
};

export type SignedAuthEvent = UnsignedAuthEvent & {
  readonly id: string;
  readonly sig: string;
};

export type EventSigner = {
  signEvent?: (event: unknown) => Promise<unknown>;
};

export type LoginProofRequest =
  | { readonly path: "/api/auth/verify-bunker"; readonly body: { readonly challengeId: string; readonly bunkerUri: string } }
  | { readonly path: "/api/auth/verify"; readonly body: { readonly challengeId: string; readonly event: SignedAuthEvent } };

const HEX_64 = /^[0-9a-f]{64}$/;
const HEX_128 = /^[0-9a-f]{128}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unreadable(): Error {
  return new Error("This challenge is unreadable.");
}

function challengeRecord(body: unknown): Record<string, unknown> & { challengeId: string } {
  if (!isRecord(body) || typeof body.challengeId !== "string" || body.challengeId === "") throw unreadable();
  return body as Record<string, unknown> & { challengeId: string };
}

function tagPair(value: unknown): readonly [string, string] {
  if (!Array.isArray(value) || value.length < 2) throw unreadable();
  const name = value[0];
  const second = value[1];
  if (typeof name !== "string" || name === "" || typeof second !== "string" || second === "") throw unreadable();
  return [name, second];
}

function unsignedEvent(body: Record<string, unknown> & { challengeId: string }): UnsignedAuthEvent {
  const event = body.event;
  if (!isRecord(event) || event.kind !== LOGIN_KIND || event.content !== "") throw unreadable();
  if (typeof event.pubkey !== "string" || !HEX_64.test(event.pubkey)) throw unreadable();
  if (typeof event.created_at !== "number" || !Number.isSafeInteger(event.created_at) || event.created_at < 0) throw unreadable();
  if (typeof body.verifyUrl !== "string" || body.verifyUrl === "" || body.method !== "POST") throw unreadable();
  if (!Array.isArray(event.tags) || event.tags.length !== 3) throw unreadable();
  const url = tagPair(event.tags[0]);
  const method = tagPair(event.tags[1]);
  const challenge = tagPair(event.tags[2]);
  if (url[0] !== "u" || url[1] !== body.verifyUrl) throw unreadable();
  if (method[0] !== "method" || method[1] !== "POST") throw unreadable();
  if (challenge[0] !== "challenge" || challenge[1] !== body.challengeId) throw unreadable();
  return {
    kind: LOGIN_KIND,
    pubkey: event.pubkey,
    created_at: event.created_at,
    content: "",
    tags: [
      ["u", url[1]],
      ["method", "POST"],
      ["challenge", body.challengeId],
    ],
  };
}

function withSignature(event: UnsignedAuthEvent, value: unknown): SignedAuthEvent {
  if (!isRecord(value) || typeof value.id !== "string" || !HEX_64.test(value.id) || typeof value.sig !== "string" || !HEX_128.test(value.sig)) {
    throw new Error("The signer did not return a signature.");
  }
  return {
    kind: event.kind,
    pubkey: event.pubkey,
    created_at: event.created_at,
    content: "",
    tags: [
      ["u", event.tags[0][1]],
      ["method", "POST"],
      ["challenge", event.tags[2][1]],
    ],
    id: value.id,
    sig: value.sig,
  };
}

export async function signedAuthEvent(body: unknown, signer: EventSigner | null): Promise<{ challengeId: string; event: SignedAuthEvent }> {
  if (typeof signer?.signEvent !== "function") {
    throw new Error("A browser extension has to sign this challenge. Nostr Connect can sign in on the login screen.");
  }
  const record = challengeRecord(body);
  const event = unsignedEvent(record);
  const signed = await signer.signEvent({
    kind: event.kind,
    pubkey: event.pubkey,
    created_at: event.created_at,
    content: event.content,
    tags: event.tags.map((tag) => [tag[0], tag[1]]),
  });
  return { challengeId: record.challengeId, event: withSignature(event, signed) };
}

export async function loginProofRequest(input: {
  challenge: unknown;
  bunkerUri: string;
  signer: EventSigner | null;
}): Promise<LoginProofRequest> {
  if (input.bunkerUri !== "") {
    return {
      path: "/api/auth/verify-bunker",
      body: { challengeId: challengeRecord(input.challenge).challengeId, bunkerUri: input.bunkerUri },
    };
  }
  const signed = await signedAuthEvent(input.challenge, input.signer);
  return { path: "/api/auth/verify", body: { challengeId: signed.challengeId, event: signed.event } };
}

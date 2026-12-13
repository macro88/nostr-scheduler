import { useEffect, useState, type FormEvent } from "react";
import { Button, Input } from "@macro88/ui";
import { containsPrivateKey } from "../../src/domain/private-key.js";
import { setToken } from "./api";
import { loginProofRequest } from "./auth-proof";
import { BunkerQrScan } from "./BunkerQrScan";
import { isNpub, npubFromHex } from "./npub";

const secretWarning = "That's a private key. This app never needs it. Paste your npub, and keep the secret in your signer.";
const bunkerSecretWarning = "That's a private key. This app never needs it. Paste a bunker link, and keep the secret in your signer.";

export type AuthSession =
  | { authenticated: false; required: boolean; mock: boolean }
  | { authenticated: true; required: boolean; mock: boolean; token: string; npub: string; tenantId: string };

type Extension = {
  signEvent?: (event: unknown) => Promise<unknown>;
  getPublicKey?: () => Promise<string>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isAuthSession(value: unknown): value is AuthSession {
  if (!isRecord(value) || typeof value.required !== "boolean" || typeof value.mock !== "boolean") return false;
  if (value.authenticated === false) return true;
  return value.authenticated === true && typeof value.token === "string" && typeof value.npub === "string" && typeof value.tenantId === "string";
}

export async function loadAuthSession(): Promise<AuthSession> {
  const response = await fetch("/api/auth/session");
  const body: unknown = await response.json();
  if (!response.ok || !isAuthSession(body)) throw new Error("Could not read the session.");
  if (body.authenticated) setToken(body.token);
  return body;
}

function isExtension(value: unknown): value is Extension {
  return isRecord(value) && typeof value.signEvent === "function";
}

function extension(): Extension | null {
  const candidate: unknown = window.nostr;
  return isExtension(candidate) ? candidate : null;
}

function canonicalNpub(value: string): string {
  const trimmed = value.trim();
  return trimmed === trimmed.toUpperCase() ? trimmed.toLowerCase() : trimmed;
}

function loginFailure(code: unknown): string {
  switch (code) {
    case "bad_signature":
      return "That signature does not match this npub.";
    case "expired":
      return "That challenge expired. Try again.";
    case "reused":
      return "That challenge was already used. Try again.";
    case "unknown_challenge":
      return "That challenge is not recognized. Try again.";
    case "npub_mismatch":
      return "That npub does not match the challenge.";
    case "bunker_mismatch":
      return "That bunker signs for a different npub.";
    case "bunker_required":
      return "Paste a bunker link from Amber, or use a browser extension.";
    case "bunker_invalid":
      return "That bunker link is not usable. It starts with bunker://.";
    case "bunker_failed":
      return "The bunker did not sign this challenge. Pair again in Amber so it can sign login.";
    default:
      return "Sign-in failed.";
  }
}

async function postJson(path: string, payload?: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(path, {
    method: "POST",
    headers: payload === undefined ? undefined : { "content-type": "application/json" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  const body: unknown = await response.json();
  if (!isRecord(body)) throw new Error("Sign-in failed.");
  if (!response.ok) throw new Error(loginFailure(body.error));
  return body;
}

export function LoginPanel({ mock, onSigned }: { mock: boolean; onSigned: () => void }) {
  const [npub, setNpub] = useState("");
  const [bunkerUri, setBunkerUri] = useState("");
  const [npubError, setNpubError] = useState("");
  const [bunkerError, setBunkerError] = useState("");
  const [formError, setFormError] = useState("");
  const [pending, setPending] = useState(false);
  const [hasExtension, setHasExtension] = useState(false);

  useEffect(() => {
    setHasExtension(extension() !== null);
    document.getElementById("login-npub")?.focus();
  }, []);

  function clearErrors(): void {
    setNpubError("");
    setBunkerError("");
    setFormError("");
  }

  async function signIn(master: string, bunker: string): Promise<void> {
    const challenge = await postJson("/api/auth/challenge", { npub: master });
    const proof = await loginProofRequest({ challenge, bunkerUri: bunker, signer: extension() });
    const verified = await postJson(proof.path, { npub: master, ...proof.body });
    if (typeof verified.token !== "string") throw new Error("Sign-in failed.");
    setToken(verified.token);
    onSigned();
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending) return;
    const master = canonicalNpub(npub);
    const bunker = bunkerUri.trim();
    clearErrors();
    if (containsPrivateKey(master)) {
      setNpubError(secretWarning);
      document.getElementById("login-npub")?.focus();
      return;
    }
    if (containsPrivateKey(bunker)) {
      setBunkerError(bunkerSecretWarning);
      document.getElementById("login-bunker")?.focus();
      return;
    }
    if (!isNpub(master)) {
      setNpubError("Paste an npub starting with npub1.");
      document.getElementById("login-npub")?.focus();
      return;
    }
    if (!bunker && extension() === null) {
      setBunkerError("Paste a bunker link from Amber, or use a browser extension.");
      document.getElementById("login-bunker")?.focus();
      return;
    }
    setPending(true);
    try {
      await signIn(master, bunker);
    } catch (caught) {
      setFormError(caught instanceof Error ? caught.message : "Sign-in failed.");
      setPending(false);
    }
  }

  async function useExtension(): Promise<void> {
    const signer = extension();
    if (typeof signer?.getPublicKey !== "function") {
      setNpubError("This extension did not share its public key. Paste the npub.");
      return;
    }
    setPending(true);
    clearErrors();
    try {
      const hex = await signer.getPublicKey();
      const encoded = npubFromHex(hex);
      if (!isNpub(encoded)) throw new Error("The extension returned a key this app cannot use.");
      setNpub(encoded);
      await signIn(encoded, "");
    } catch (caught) {
      setFormError(caught instanceof Error ? caught.message : "Sign-in failed.");
      setPending(false);
    }
  }

  async function useMock(): Promise<void> {
    setPending(true);
    clearErrors();
    try {
      const verified = await postJson("/api/auth/mock");
      if (typeof verified.token !== "string") throw new Error("Sign-in failed.");
      setToken(verified.token);
      onSigned();
    } catch (caught) {
      setFormError(caught instanceof Error ? caught.message : "Sign-in failed.");
      setPending(false);
    }
  }

  return (
    <>
      <header>
        <div className="brand-nav">
          <span className="wordmark">Scheduler</span>
        </div>
      </header>
      <main>
        <form className="profile-setup" data-testid="login" onSubmit={(event) => void onSubmit(event)}>
          <p className="page-kicker">Account</p>
          <h1 id="section-title" tabIndex={-1}>
            Sign in
          </h1>
          <p className="setup-lead">Prove control of your npub. Your private key stays in your signer.</p>
          <Input
            id="login-npub"
            className="mono"
            label="Public identity (npub)"
            hint="Paste an npub, or take it from a browser extension."
            value={npub}
            error={npubError || undefined}
            onChange={(event) => {
              setNpub(event.target.value);
              if (npubError) setNpubError("");
              if (formError) setFormError("");
            }}
          />
          <Input
            id="login-bunker"
            className="mono"
            label="Bunker link"
            placeholder="bunker://"
            hint="Scan the QR from Amber, or paste the bunker link."
            value={bunkerUri}
            error={bunkerError || undefined}
            onChange={(event) => {
              setBunkerUri(event.target.value);
              if (bunkerError) setBunkerError("");
              if (formError) setFormError("");
            }}
          />
          <BunkerQrScan
            disabled={pending}
            onUri={(uri) => {
              if (containsPrivateKey(uri)) {
                setBunkerUri("");
                setBunkerError(bunkerSecretWarning);
                return;
              }
              setBunkerError("");
              setFormError("");
              setBunkerUri(uri);
            }}
            onError={setBunkerError}
          />
          <div className="profile-actions">
            <Button type="submit" variant="primary" data-testid="login-submit" disabled={pending}>
              Sign in
            </Button>
            {hasExtension ? (
              <Button type="button" variant="outline" data-testid="login-extension" disabled={pending} onClick={() => void useExtension()}>
                Use extension
              </Button>
            ) : null}
            {mock ? (
              <Button type="button" variant="outline" data-testid="login-mock" disabled={pending} onClick={() => void useMock()}>
                Sign in with the demo key
              </Button>
            ) : null}
          </div>
          {formError ? <p role="alert">{formError}</p> : null}
          <p>Amber or another bunker signs this challenge. The private key stays in the signer.</p>
          <p className="field-note">A bunker paired only for notes may need a fresh pair so it can sign login, kind 27235.</p>
        </form>
      </main>
    </>
  );
}

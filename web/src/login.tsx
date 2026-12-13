import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import QRCode from "qrcode";
import { Button, Input, RadioGroup } from "@macro88/ui";
import { containsPrivateKey } from "../../src/domain/private-key.js";
import { setToken } from "./api";
import { loginProofRequest } from "./auth-proof";
import { isNpub, npubFromHex } from "./npub";

const secretWarning = "That's a private key. This app never needs it. Paste your npub, and keep the secret in your signer.";
const bunkerSecretWarning = "That's a private key. This app never needs it. Paste a bunker link, and keep the secret in your signer.";

const loginChoices = [
  { value: "extension", label: "Browser extension", description: "Alby, nos2x, or another NIP-07 signer" },
  { value: "connect", label: "Nostr Connect", description: "Amber or another remote signer" },
] as const;

type LoginChoice = (typeof loginChoices)[number]["value"];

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

function isLoginChoice(value: string): value is LoginChoice {
  return value === "connect" || value === "extension";
}

function canonicalNpub(value: string): string {
  const trimmed = value.trim();
  return trimmed === trimmed.toUpperCase() ? trimmed.toLowerCase() : trimmed;
}

function assertedNpub(value: string): string | undefined {
  const master = canonicalNpub(value);
  if (master === "" || containsPrivateKey(master) || !isNpub(master)) return undefined;
  return master;
}

function loginFailure(code: unknown): string {
  if (typeof code === "string" && code.includes(" ")) return code;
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
      return "Paste a bunker:// URL, or choose a browser extension.";
    case "bunker_invalid":
      return "That bunker link is not usable. It starts with bunker://.";
    case "bunker_failed":
      return "The bunker did not sign this challenge. Pair again in Amber so it can sign login.";
    case "connect_timeout":
      return "Amber did not approve in time. Choose Wait again.";
    case "connect_expired":
      return "That code expired. Choose Wait again.";
    case "unknown_connect":
      return "That sign-in code is no longer valid. Choose Wait again.";
    case "connect_busy":
      return "This code is already waiting for approval.";
    case "connect_relay":
      return "The connect relays did not accept a connection. Choose Wait again.";
    default:
      return "Sign-in failed.";
  }
}

async function postJson(path: string, payload?: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const response = await fetch(path, {
    method: "POST",
    headers: payload === undefined ? undefined : { "content-type": "application/json" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
    signal,
  });
  const body: unknown = await response.json();
  if (!isRecord(body)) throw new Error("Sign-in failed.");
  if (!response.ok) throw new Error(loginFailure(body.error));
  return body;
}

const copyTimers = new WeakMap<HTMLButtonElement, number>();
let lastCopyMessage = "";

function legacyCopy(text: string): boolean {
  const previousFocus = document.activeElement;
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.cssText = "position:fixed;inset-block-start:0;opacity:0";
  document.body.append(field);
  field.select();
  try {
    return document.execCommand("copy");
  } finally {
    field.remove();
    if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true });
  }
}

async function writeClipboard(button: HTMLButtonElement, text: string): Promise<void> {
  if (text === "") return;
  const tip = button.parentElement?.querySelector(".tip");
  if (!(tip instanceof HTMLElement)) return;
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    ok = legacyCopy(text);
  }
  window.clearTimeout(copyTimers.get(button));
  let message = ok ? "Copied" : "Copy failed";
  if (message === lastCopyMessage) message += "\u00A0";
  lastCopyMessage = message;
  button.toggleAttribute("data-copied", ok);
  button.toggleAttribute("data-failed", !ok);
  tip.textContent = "";
  requestAnimationFrame(() => {
    tip.textContent = message;
  });
  copyTimers.set(
    button,
    window.setTimeout(() => {
      button.removeAttribute("data-copied");
      button.removeAttribute("data-failed");
      tip.textContent = "";
    }, 2000),
  );
}

export function LoginPanel({ mock, onSigned }: { mock: boolean; onSigned: () => void }) {
  const [choice, setChoice] = useState<LoginChoice>("connect");
  const [npub, setNpub] = useState("");
  const [bunkerUri, setBunkerUri] = useState("");
  const [npubError, setNpubError] = useState("");
  const [bunkerError, setBunkerError] = useState("");
  const [formError, setFormError] = useState("");
  const [connectError, setConnectError] = useState("");
  const [pending, setPending] = useState(false);
  const [hasExtension, setHasExtension] = useState(false);
  const [connectUri, setConnectUri] = useState("");
  const [svg, setSvg] = useState("");
  const [sentNpub, setSentNpub] = useState("");
  const [attempt, setAttempt] = useState(0);
  const npubRef = useRef(npub);
  npubRef.current = npub;
  const onSignedRef = useRef(onSigned);
  onSignedRef.current = onSigned;
  const copyRef = useRef<HTMLButtonElement>(null);
  const connectAbort = useRef<AbortController | null>(null);

  useEffect(() => {
    setHasExtension(extension() !== null);
  }, []);

  useEffect(() => {
    const button = copyRef.current;
    if (!button) return;
    button.setAttribute("command", "--copy");
    button.setAttribute("commandfor", "login-connect-uri");
  }, [connectUri]);

  useEffect(() => {
    if (!("CommandEvent" in window)) return;
    const onCommand = (event: Event) => {
      if (!("command" in event) || typeof event.command !== "string" || !event.command.startsWith("--copy")) return;
      const source = "source" in event && event.source instanceof HTMLButtonElement ? event.source : null;
      if (!source || source.dataset.testid !== "login-copy-uri") return;
      const target = document.getElementById("login-connect-uri");
      if (target instanceof HTMLInputElement) void writeClipboard(source, target.value);
    };
    document.addEventListener("command", onCommand, true);
    return () => document.removeEventListener("command", onCommand, true);
  }, []);

  useEffect(() => {
    if (choice !== "connect") return;
    const controller = new AbortController();
    connectAbort.current = controller;
    let cancelled = false;
    setConnectError("");
    setConnectUri("");
    setSvg("");
    const asserted = assertedNpub(npubRef.current) ?? "";
    setSentNpub(asserted);
    void (async () => {
      try {
        const started = await postJson("/api/auth/connect", asserted === "" ? {} : { npub: asserted }, controller.signal);
        if (cancelled) return;
        const uri = started.connectUri;
        const pendingId = started.pendingId;
        if (typeof uri !== "string" || typeof pendingId !== "string") throw new Error("Sign-in failed.");
        setConnectUri(uri);
        const markup = await QRCode.toString(uri, { type: "svg", margin: 1, width: 220 });
        if (cancelled) return;
        setSvg(markup);
        const verified = await postJson("/api/auth/connect/await", asserted === "" ? { pendingId } : { pendingId, npub: asserted }, controller.signal);
        if (cancelled) return;
        if (typeof verified.token !== "string") throw new Error("Sign-in failed.");
        setToken(verified.token);
        onSignedRef.current();
      } catch (caught) {
        if (cancelled || (isRecord(caught) && caught.name === "AbortError")) return;
        setConnectError(caught instanceof Error ? caught.message : "Sign-in failed.");
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
      if (connectAbort.current === controller) connectAbort.current = null;
    };
  }, [attempt, choice]);

  function selectChoice(value: string): void {
    if (!isLoginChoice(value) || value === choice) return;
    setChoice(value);
    setConnectError("");
    setFormError("");
    setNpubError("");
    setBunkerError("");
    if (value === "extension") setHasExtension(extension() !== null);
  }

  function onCopyClick(event: MouseEvent<HTMLButtonElement>): void {
    if ("CommandEvent" in window) return;
    const target = document.getElementById("login-connect-uri");
    if (target instanceof HTMLInputElement) void writeClipboard(event.currentTarget, target.value);
  }

  async function signIn(master: string, bunker: string): Promise<void> {
    const challenge = await postJson("/api/auth/challenge", { npub: master });
    const proof = await loginProofRequest({ challenge, bunkerUri: bunker, signer: extension() });
    const verified = await postJson(proof.path, { npub: master, ...proof.body });
    if (typeof verified.token !== "string") throw new Error("Sign-in failed.");
    setToken(verified.token);
    onSigned();
  }

  async function onBunker(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending) return;
    const master = canonicalNpub(npub);
    const bunker = bunkerUri.trim();
    setNpubError("");
    setBunkerError("");
    setFormError("");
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
    if (!bunker.startsWith("bunker://")) {
      setBunkerError("Paste a bunker:// URL from Amber.");
      document.getElementById("login-bunker")?.focus();
      return;
    }
    connectAbort.current?.abort();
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
    if (signer === null) {
      setHasExtension(false);
      return;
    }
    if (typeof signer.getPublicKey !== "function") {
      setFormError("This extension did not share its public key.");
      return;
    }
    setPending(true);
    setFormError("");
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
    connectAbort.current?.abort();
    setPending(true);
    setFormError("");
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

  const typedNpub = assertedNpub(npub);
  const npubChanged = choice === "connect" && typedNpub !== undefined && typedNpub !== sentNpub;

  return (
    <>
      <header>
        <div className="brand-nav">
          <span className="wordmark">Scheduler</span>
        </div>
      </header>
      <main>
        <form className="profile-setup" data-testid="login" onSubmit={(event) => void onBunker(event)}>
          <p className="page-kicker">Account</p>
          <h1 id="section-title" tabIndex={-1}>
            Sign in
          </h1>
          <p className="setup-lead">Choose a signer. Your private key stays in your signer.</p>
          <div className="login-methods">
            <RadioGroup id="login-method" label="Sign in with" name="login-method" options={loginChoices} value={choice} onValueChange={selectChoice} />
          </div>
          {choice === "extension" ? (
            hasExtension ? (
              <div className="login-extension">
                <p>The extension signs this login. The private key stays in the extension.</p>
                <Button type="button" variant="primary" data-testid="login-extension" disabled={pending} onClick={() => void useExtension()}>
                  Sign in
                </Button>
              </div>
            ) : (
              <div className="login-extension" data-testid="login-extension-missing">
                <p>This browser has no signer extension. Install Alby or nos2x, then reload.</p>
                <p>Amber can approve this login with Nostr Connect.</p>
                <Button type="button" variant="outline" onClick={() => selectChoice("connect")}>
                  Use Nostr Connect
                </Button>
              </div>
            )
          ) : (
            <div className="login-connect">
              <p>In Amber, open Applications, tap +, and scan this code. Keep this page open.</p>
              {!connectError || connectUri ? (
                <div className="pair-qr login-qr" data-testid="login-connect-qr" role="img" aria-label="Scan with Amber to sign in" aria-busy={svg === ""}>
                  {svg ? (
                    <div dangerouslySetInnerHTML={{ __html: svg.replace("<svg", '<svg aria-hidden="true" focusable="false"') }} />
                  ) : (
                    <p>Preparing the code…</p>
                  )}
                </div>
              ) : null}
              {connectUri ? (
                <label className="login-uri" htmlFor="login-connect-uri">
                  Nostr Connect URI
                  <input id="login-connect-uri" readOnly spellCheck={false} autoComplete="off" value={connectUri} />
                </label>
              ) : null}
              <div className="login-copy">
                <Button type="button" variant="outline" size="sm" data-testid="login-copy-uri" ref={copyRef} disabled={!connectUri} onClick={onCopyClick}>
                  Copy URI
                </Button>
                <span className="tip" role="status" data-testid="login-copy-status" />
              </div>
              {connectUri && !connectError ? (
                <p className="field-note" data-testid="login-connect-status" role="status">
                  Waiting for approval…
                </p>
              ) : null}
              {connectError ? (
                <p role="alert" data-testid="login-connect-error">
                  {connectError}
                </p>
              ) : null}
              <Input
                id="login-npub"
                className="mono"
                label="Public identity (npub)"
                hint="Optional for the code. Required when you paste a bunker URL. Choose Update code after you paste an npub."
                autoComplete="off"
                spellCheck={false}
                value={npub}
                error={npubError || undefined}
                onChange={(event) => {
                  const next = event.target.value;
                  setNpub(next);
                  if (containsPrivateKey(next)) setNpubError(secretWarning);
                  else if (npubError) setNpubError("");
                  if (formError) setFormError("");
                }}
              />
              {npubChanged ? (
                <Button type="button" variant="outline" size="sm" data-testid="login-update-code" onClick={() => setAttempt((current) => current + 1)}>
                  Update code
                </Button>
              ) : null}
              {connectError ? (
                <Button type="button" variant="outline" size="sm" data-testid="login-wait-again" onClick={() => setAttempt((current) => current + 1)}>
                  Wait again
                </Button>
              ) : null}
              <details className="login-fallback">
                <summary>Or paste a bunker:// URL</summary>
                <Input
                  id="login-bunker"
                  className="mono"
                  label="Bunker URL"
                  placeholder="bunker://"
                  autoComplete="off"
                  spellCheck={false}
                  value={bunkerUri}
                  error={bunkerError || undefined}
                  onChange={(event) => {
                    setBunkerUri(event.target.value);
                    if (bunkerError) setBunkerError("");
                    if (formError) setFormError("");
                  }}
                />
                <div className="profile-actions">
                  <Button type="submit" variant="outline" data-testid="login-bunker-submit" disabled={pending}>
                    Connect
                  </Button>
                </div>
              </details>
              <p className="field-note">If Amber already allowed notes only, pair again so it can sign this login.</p>
            </div>
          )}
          {formError ? <p role="alert">{formError}</p> : null}
          {mock ? (
            <div className="profile-actions">
              <Button type="button" variant="outline" data-testid="login-mock" disabled={pending} onClick={() => void useMock()}>
                Sign in with the demo key
              </Button>
            </div>
          ) : null}
        </form>
      </main>
    </>
  );
}

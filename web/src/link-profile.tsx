import { useEffect, useState, type FormEvent } from "react";
import { api } from "./api";
import { signedAuthEvent } from "./auth-proof";
import { containsPrivateKey } from "../../src/domain/private-key.js";
import { isNpub, npubFromHex, shortNpub } from "./npub";

export type ProfileLinkRow = {
  npub: string;
  pubkey: string;
  linkedAt: number;
  master: boolean;
};

export type ProfileLinkList = {
  enforced: boolean;
  links: ProfileLinkRow[];
};

const secretWarning = "That's a private key. This app never needs it. Paste your npub, and keep the secret in your signer.";

const linkCodes = new Set(["bad_signature", "expired", "reused", "unknown_challenge", "npub_mismatch", "already_linked", "master_identity"]);

type Extension = {
  signEvent?: (event: unknown) => Promise<unknown>;
  getPublicKey?: () => Promise<string>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function extension(): Extension | null {
  const candidate: unknown = window.nostr;
  if (!isRecord(candidate) || typeof candidate.signEvent !== "function") return null;
  return candidate;
}

function canonicalNpub(value: string): string {
  const trimmed = value.trim();
  return trimmed === trimmed.toUpperCase() ? trimmed.toLowerCase() : trimmed;
}

function linkFailure(code: string): string {
  switch (code) {
    case "bad_signature":
      return "That signature does not match this npub.";
    case "expired":
      return "That challenge expired. Request a new one.";
    case "reused":
      return "That challenge was already used. Request a new one.";
    case "unknown_challenge":
      return "That challenge is not recognized. Request a new one.";
    case "npub_mismatch":
      return "That npub does not match the challenge.";
    case "already_linked":
      return "That npub is linked to another account.";
    case "master_identity":
      return "The account npub stays linked.";
    default:
      return "The npub could not be linked.";
  }
}

function shownError(caught: unknown): string {
  const message = caught instanceof Error ? caught.message : "";
  if (linkCodes.has(message)) return linkFailure(message);
  return message || "The npub could not be linked.";
}

export function ProfileLinks({ links, onChanged }: { links: ProfileLinkRow[]; onChanged: () => void }) {
  const [npub, setNpub] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [hasExtension, setHasExtension] = useState(false);

  useEffect(() => {
    setHasExtension(extension() !== null);
  }, []);

  async function linkNpub(candidate: string): Promise<void> {
    const challenge: unknown = await api("/api/profiles/links/challenge", {
      method: "POST",
      body: JSON.stringify({ npub: candidate }),
    });
    const proof = await signedAuthEvent(challenge, extension());
    await api("/api/profiles/links", {
      method: "POST",
      body: JSON.stringify({ npub: candidate, challengeId: proof.challengeId, event: proof.event }),
    });
    setNpub("");
    onChanged();
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending) return;
    const candidate = canonicalNpub(npub);
    if (containsPrivateKey(candidate)) {
      setError(secretWarning);
      document.getElementById("link-npub")?.focus();
      return;
    }
    if (!isNpub(candidate)) {
      setError("Paste an npub starting with npub1.");
      document.getElementById("link-npub")?.focus();
      return;
    }
    setPending(true);
    setError("");
    try {
      await linkNpub(candidate);
      setPending(false);
    } catch (caught) {
      setError(shownError(caught));
      setPending(false);
      document.getElementById("link-npub")?.focus();
    }
  }

  async function useExtension(): Promise<void> {
    const signer = extension();
    if (typeof signer?.getPublicKey !== "function") {
      setError("This extension did not share its public key. Paste the npub.");
      document.getElementById("link-npub")?.focus();
      return;
    }
    setPending(true);
    setError("");
    try {
      const encoded = npubFromHex(await signer.getPublicKey());
      if (!isNpub(encoded)) throw new Error("The extension returned a key this app cannot use.");
      setNpub(encoded);
      await linkNpub(encoded);
      setPending(false);
    } catch (caught) {
      setError(shownError(caught));
      setPending(false);
      document.getElementById("link-npub")?.focus();
    }
  }

  async function unlink(target: string): Promise<void> {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await api(`/api/profiles/links/${encodeURIComponent(target)}`, { method: "DELETE" });
      onChanged();
    } catch (caught) {
      setError(shownError(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="link-block">
      <p className="menu-label" id="link-label">Linked npubs</p>
      <ul className="link-list">
        {links.map((link) => (
          <li key={link.npub}>
            <span className="mono">{shortNpub(link.npub)}</span>
            {link.master ? (
              <span className="link-role">Account</span>
            ) : (
              <button type="button" disabled={pending} onClick={() => void unlink(link.npub)}>
                Unlink
              </button>
            )}
          </li>
        ))}
      </ul>
      <form className="link-form" method="post" action="/api/profiles/links" aria-labelledby="link-label" onSubmit={(event) => void onSubmit(event)}>
        <label htmlFor="link-npub">npub to link</label>
        <input
          id="link-npub"
          name="npub"
          className="mono"
          value={npub}
          required
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          enterKeyHint="done"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "link-npub-error" : "link-npub-hint"}
          onChange={(event) => {
            setNpub(event.target.value);
            if (error) setError("");
          }}
        />
        <p id="link-npub-hint">The private key stays in the signer.</p>
        {error ? (
          <p id="link-npub-error" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" data-testid="link-npub-submit" disabled={pending}>
          Link npub
        </button>
        {hasExtension ? (
          <button type="button" disabled={pending} onClick={() => void useExtension()}>
            Use extension
          </button>
        ) : null}
      </form>
    </div>
  );
}

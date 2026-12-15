import { useEffect, useRef, useState } from "react";
import { Badge, Button, ConfirmSheet, Input, RadioGroup, Switch } from "@macro88/ui";
import { api, type Profile } from "../api";
import { containsPrivateKey } from "../../../src/domain/private-key.js";
import { isNpub, shortNpub } from "../npub";
import { holdProfileSavedToast } from "../tour";
import { notifySuccess } from "../toasts";

const secretWarning =
  "That's a private key (nsec). This app never needs it. Paste your npub, and keep your nsec in your signer.";

const signerOptions = [
  { value: "nip07", label: "Browser extension", description: "Signs in this browser." },
  { value: "nip46", label: "Remote signer (bunker)", description: "Pair Amber after this profile is saved." },
  { value: "nip55", label: "Android app", description: "Signs on an Android phone." },
] as const;

type SignerKind = "" | (typeof signerOptions)[number]["value"];
type RelayRow = { url: string; public: boolean; unreachable: boolean };

function loopbackUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "ws:" || url.protocol === "wss:") && ["127.0.0.1", "localhost", "::1"].includes(url.hostname.replace(/^\[|\]$/g, ""));
  } catch {
    return false;
  }
}

function signerStatus(kind: SignerKind): string {
  if (kind === "nip07") return "Not connected yet. It will be used later, on Sign.";
  if (kind === "nip46") return "Not paired. You can pair it after this profile is saved.";
  if (kind === "nip55") return "It will be used on the phone, when you sign.";
  return "";
}

export function FirstRun({
  profile,
  onSaved,
  onExit,
  initialNpub,
}: {
  profile?: Profile;
  onSaved: (id: string) => void;
  onExit?: () => void;
  initialNpub?: string;
}) {
  const seeded = profile?.npub ?? initialNpub ?? "";
  const [phase, setPhase] = useState<"welcome" | "identity" | "connect" | "setup">(profile ? "setup" : "welcome");
  const [label, setLabel] = useState(profile?.label ?? "");
  const [npub, setNpub] = useState(seeded);
  const [npubOpen, setNpubOpen] = useState(seeded === "");
  const [kind, setKind] = useState<SignerKind>(
    profile?.signer.kind === "nip07" || profile?.signer.kind === "nip46" || profile?.signer.kind === "nip55" ? profile.signer.kind : "",
  );
  const [relays, setRelays] = useState<RelayRow[]>((profile?.relays ?? []).map((item) => ({ url: item.url, public: item.public, unreachable: false })));
  const [relayDraft, setRelayDraft] = useState("");
  const [relayError, setRelayError] = useState("");
  const [readNip65, setReadNip65] = useState(profile?.readNip65 === true);
  const [allowPublic, setAllowPublic] = useState(profile?.allowPublicRelays === true);
  const [askPublic, setAskPublic] = useState(false);
  const [nameError, setNameError] = useState("");
  const [npubError, setNpubError] = useState("");
  const [signerError, setSignerError] = useState("");
  const [formError, setFormError] = useState("");
  const [secret, setSecret] = useState("");
  const [pending, setPending] = useState(false);
  const saving = useRef(false);
  const ticket = useRef(0);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const continueRef = useRef<HTMLButtonElement>(null);
  const startRef = useRef<HTMLButtonElement>(null);
  const focusMode = useRef<"title" | "start" | "continue" | "name" | "npub" | "signer" | "form" | "stay">(profile ? "title" : "start");

  useEffect(() => {
    const header = document.querySelector("header");
    if (!(header instanceof HTMLElement)) return;
    header.inert = true;
    return () => {
      header.inert = false;
    };
  }, []);

  useEffect(() => {
    const mode = focusMode.current;
    focusMode.current = "stay";
    if (mode === "start") startRef.current?.focus();
    else if (mode === "continue") continueRef.current?.focus();
    else if (mode === "name") document.getElementById("profile-name")?.focus();
    else if (mode === "npub") document.getElementById("profile-npub")?.focus();
    else if (mode === "signer") document.getElementById("signer-kind-option-0")?.focus();
    else if (mode === "form") document.getElementById("setup-error")?.focus();
    else if (mode === "title") titleRef.current?.focus();
  }, [phase, nameError, npubError, signerError, formError]);

  useEffect(() => {
    const group = document.querySelector<HTMLElement>('[aria-labelledby="signer-kind-label"]');
    if (!group) return;
    if (signerError) {
      group.setAttribute("aria-invalid", "true");
      group.setAttribute("aria-describedby", "signer-kind-error");
    } else {
      group.removeAttribute("aria-invalid");
      group.removeAttribute("aria-describedby");
    }
  }, [signerError, phase]);

  function take(value: string, apply: (next: string) => void, field: string) {
    if (containsPrivateKey(value)) {
      apply("");
      setSecret(field);
      if (field === "label") setNameError("");
      if (field === "npub") setNpubError("");
      return;
    }
    if (secret === field) setSecret("");
    if (field === "label") setNameError("");
    if (field === "npub") setNpubError("");
    apply(value);
  }

  function validateIdentity(): boolean {
    const nextName = label.trim() ? "" : "Enter a profile name.";
    let nextNpub = "";
    if (!npub.trim()) nextNpub = "Paste an npub starting with npub1.";
    else if (/^[0-9a-fA-F]{64}$/.test(npub.trim())) nextNpub = "That looks like a hex key. Paste the npub instead.";
    else if (!isNpub(npub.trim())) nextNpub = "That isn't an npub. It starts with npub1.";
    setNameError(nextName);
    setNpubError(nextNpub);
    if (nextName) {
      focusMode.current = "name";
      return false;
    }
    if (nextNpub) {
      focusMode.current = "npub";
      return false;
    }
    return true;
  }

  function back() {
    ticket.current += 1;
    setNameError("");
    setNpubError("");
    setSignerError("");
    setFormError("");
    setSecret("");
    if (!profile && phase === "connect") {
      focusMode.current = "title";
      setPhase("identity");
      return;
    }
    if (!profile) {
      focusMode.current = "start";
      setPhase("welcome");
      return;
    }
    onExit?.();
  }

  async function probe(url: string) {
    if (!loopbackUrl(url)) return;
    try {
      const body = await api<{ reachable: boolean }>("/api/profiles/relay-probe", { method: "POST", body: JSON.stringify({ url }) });
      setRelays((current) => current.map((item) => (item.url === url ? { ...item, unreachable: !body.reachable } : item)));
    } catch {
      setRelays((current) => current.map((item) => (item.url === url ? { ...item, unreachable: true } : item)));
    }
  }

  function addRelay() {
    const url = relayDraft.trim();
    if (containsPrivateKey(url)) {
      setRelayDraft("");
      setSecret("relay");
      return;
    }
    let parsed = false;
    try {
      parsed = Boolean(new URL(url));
    } catch {
      parsed = false;
    }
    if (!parsed || (!url.startsWith("ws://") && !url.startsWith("wss://"))) {
      setRelayError("Relay addresses start with ws:// or wss://.");
      return;
    }
    const isPublic = !loopbackUrl(url);
    if (isPublic && !allowPublic) {
      setRelayError("Public relays are off for this profile. Notes sent to a public relay are public and can't be fully taken back.");
      return;
    }
    setRelayError("");
    setRelays((current) => [...current, { url, public: isPublic, unreachable: false }]);
    setRelayDraft("");
    if (!isPublic) void probe(url);
  }

  async function saveProfile() {
    if (saving.current) return;
    const identityOk = validateIdentity();
    if (!kind) {
      setSignerError("Choose a signing method.");
      if (identityOk) focusMode.current = "signer";
    }
    if (!identityOk || !kind) {
      if (!identityOk && !profile) setPhase("identity");
      return;
    }
    saving.current = true;
    setPending(true);
    const current = ticket.current + 1;
    ticket.current = current;
    const body = {
      label: label.trim(),
      npub: npub.trim(),
      signer: { kind },
      relays: relays.map((item) => item.url),
      readNip65,
      allowPublicRelays: allowPublic,
      ...(profile ? { criteriaPath: "" } : {}),
    };
    try {
      const saved = await api<Profile>(profile ? `/api/profiles/${profile.id}` : "/api/profiles", {
        method: profile ? "PATCH" : "POST",
        body: JSON.stringify(body),
      });
      if (current !== ticket.current) return;
      if (!holdProfileSavedToast()) notifySuccess("Profile saved.");
      onSaved(saved.id);
    } catch (caught) {
      if (current !== ticket.current) return;
      const message = caught instanceof Error ? caught.message : "";
      if (message.includes("already has a profile")) {
        setNpubOpen(true);
        setFormError("");
        setNpubError(message.replace(/^npub:\s*/, ""));
        focusMode.current = "npub";
        if (!profile) setPhase("identity");
      } else {
        setFormError("The profile could not be saved. Try again.");
        focusMode.current = "form";
      }
    } finally {
      saving.current = false;
      setPending(false);
    }
  }

  function begin() {
    focusMode.current = "title";
    setPhase("identity");
  }

  function continueIdentity() {
    if (!validateIdentity()) return;
    focusMode.current = "title";
    setPhase("connect");
  }

  return (
    <>
      {profile ? null : (
        <div className="onboard-stage" inert aria-hidden="true">
          <header>
            <div className="brand-row">
              <span className="wordmark">Scheduler</span>
              <span className="profile">
                <span className="profile-avatar" data-letter="Y" />
                <span className="profile-label">You</span>
              </span>
            </div>
            <div className="section-nav">
              <div className="nav-primary">
                {["Compose", "Queue", "Sign"].map((name) => (
                  <button key={name} type="button" aria-current={name === "Compose" ? "page" : undefined}>{name}</button>
                ))}
              </div>
              <div className="nav-secondary">
                {["Inbox", "Log", "Board", "Dashboard", "Outliers", "Research", "Performance", "Lookup", "Team"].map((name) => (
                  <button key={name} type="button">{name}</button>
                ))}
              </div>
            </div>
          </header>
          <div className="onboard-stage-main">
            <div className="split">
              <section className="write-pane">
                <h1>Write a note</h1>
                <div className="tabs">
                  <span className="tab" aria-pressed="true">Note</span>
                  <span className="tab">Thread</span>
                  <span className="tab">Reply</span>
                </div>
                <div className="compose-stage">
                  <div className="compose-fields">
                    <div className="editor">Write a note</div>
                    <p className="media-attach">Add image or video</p>
                  </div>
                </div>
                <div className="composer-foot">
                  <div className="composer-meta">
                    <span className="meta-pair">
                      <span className="meta-name">When</span>
                      <span className="date-ctrl">Sun 13 Dec, 19:00</span>
                      <span className="meta-name">Zone</span>
                      <span className="schedule-zone">Local time</span>
                    </span>
                    <span className="meta-pair">
                      <span className="meta-name">Count</span>
                      <span className="char-count">0 / 280</span>
                    </span>
                  </div>
                  <div className="composer-actions">
                    <span className="onboard-stage-quiet">Save without scheduling</span>
                    <span className="onboard-stage-primary">Sign &amp; schedule</span>
                  </div>
                </div>
              </section>
              <aside className="queue-pane">
                <section className="drafts-pane">
                  <div className="pane-head"><h2>Drafts</h2><span className="text-link">New note</span></div>
                  <p>No saved drafts.</p>
                </section>
                <section>
                  <div className="pane-head"><h2>Upcoming</h2><span className="text-link">View queue</span></div>
                  <p>No notes in the queue.</p>
                </section>
              </aside>
            </div>
          </div>
        </div>
      )}
      <div className="onboard-scrim" aria-hidden="true" />
      <div className="onboard-card" role="dialog" aria-modal="true" aria-labelledby="section-title">
      <form
        className="profile-setup onboard"
        data-testid="profile-create"
        onSubmit={(event) => {
          event.preventDefault();
          if (phase === "welcome") {
            begin();
            return;
          }
          if (phase === "identity") {
            continueIdentity();
            return;
          }
          void saveProfile();
        }}
      >
        {phase === "welcome" ? (
          <div className="onboard-welcome">
            <h1 id="section-title" className="onboard-brand" ref={titleRef} tabIndex={-1}>
              Scheduler
            </h1>
            <p>Schedule notes you sign.</p>
            <Button ref={startRef} type="submit" variant="primary" data-testid="setup-start">
              Get started
            </Button>
          </div>
        ) : (
          <>
        <div className="onboard-body">
        {profile ? null : (
          <div className="setup-progress" aria-hidden="true">
            <span className="is-fill" />
            <span className={phase === "connect" ? "is-fill" : "is-current"} />
            <span className={phase === "connect" ? "is-current" : ""} />
          </div>
        )}
        <h1 id="section-title" ref={titleRef} tabIndex={-1}>
          {phase === "connect" ? "How you'll sign" : "Your profile"}
        </h1>
        <section aria-labelledby="section-title">
            <p className="setup-lead">
              {phase === "connect"
                ? "Choose a signer. The secret key stays there."
                : phase === "identity"
                  ? "A name and the public key people see."
                  : "A name, your npub, and a signer. The secret key stays in your signer."}
            </p>
            {phase === "connect" ? null : (
            <>
            <Input id="profile-name" label="Profile name" value={label} error={secret === "label" ? secretWarning : nameError || undefined} onChange={(event) => take(event.target.value, setLabel, "label")} />
            {npubOpen ? (
              <Input
                id="profile-npub"
                className="mono"
                label="Public identity (npub)"
                value={npub}
                error={secret === "npub" ? secretWarning : npubError || undefined}
                onChange={(event) =>
                  take(event.target.value, (next) => {
                    setNpub(next);
                    if (isNpub(next)) setNpubOpen(false);
                  }, "npub")
                }
              />
            ) : (
              <div className="npub-settled">
                <span className="npub-settled-label">Public identity</span>
                <div className="npub-settled-line">
                  <span className="mono" data-testid="npub-settled">{shortNpub(npub)}</span>
                  <Button type="button" variant="ghost" onClick={() => void navigator.clipboard.writeText(npub)}>Copy</Button>
                  <Button type="button" variant="ghost" data-testid="change-npub" onClick={() => setNpubOpen(true)}>Change</Button>
                </div>
              </div>
            )}
            </>
            )}
            {phase === "identity" ? null : (
            <>
            <div className="onboard-cards">
              <RadioGroup id="signer-kind" label="Signing method" name="signer-kind" options={signerOptions} value={kind} onValueChange={(value) => { setKind(value as SignerKind); setSignerError(""); }} />
            </div>
            {signerError ? <p id="signer-kind-error" className="error" role="alert">{signerError}</p> : null}
            {kind ? <p className="field-note" data-testid="signer-status" aria-live="polite">{signerStatus(kind)}</p> : null}
            </>
            )}
            {phase === "connect" ? <p>Relays can be set after save.</p> : null}
            {profile ? <p>Public relays stay off unless you allow them.</p> : null}
            {profile ? (
            <details className="relay-settings">
              <summary>Relay settings</summary>
              <h2>Relays</h2>
              {relays.length === 0 ? <p className="field-note">No relays yet. Add a local relay, such as ws://127.0.0.1 with its port.</p> : null}
              <ul className="relay-list">
                {relays.map((item) => (
                  <li key={item.url} className={`relay-row${item.public && !allowPublic ? " is-off" : ""}`} data-testid="relay-row">
                    <span className="mono">{item.url}</span>
                    {item.public && allowPublic ? <Badge tone="warning" className="public-badge">Public</Badge> : null}
                    {item.public && !allowPublic ? <span className="muted">Off: public relays not allowed</span> : null}
                    <Button type="button" variant="ghost" aria-label={`Remove ${item.url}`} onClick={() => setRelays((current) => current.filter((row) => row.url !== item.url))}>Remove</Button>
                    {item.unreachable ? (
                      <p className="field-note">Can't reach this relay right now. <button type="button" className="text-button" onClick={() => void probe(item.url)}>Retry</button></p>
                    ) : null}
                  </li>
                ))}
              </ul>
              <div className="relay-add">
                <Input className="mono" label="Relay" value={relayDraft} error={secret === "relay" ? secretWarning : undefined} onChange={(event) => take(event.target.value, setRelayDraft, "relay")} />
                <Button type="button" variant="outline" data-testid="add-relay" onClick={addRelay}>Add relay</Button>
              </div>
              {relayError ? <p className="warn-line" data-testid="relay-warning">{relayError}</p> : null}
              <div className="switch-block">
                <Switch id="nip65-switch" label="Read this npub's relay list (NIP-65)" checked={readNip65} onCheckedChange={setReadNip65} />
                <p className="field-note">Turning this on contacts public relays to fetch your relay list. Public relays found there are listed but stay off unless you allow public relays.</p>
              </div>
              <div className="switch-block public-opt">
                <Switch
                  id="public-switch"
                  label="Allow public relays"
                  checked={allowPublic}
                  onCheckedChange={(checked) => {
                    if (checked) {
                      setAskPublic(true);
                      return;
                    }
                    setAllowPublic(false);
                  }}
                />
                <p className="field-note">Off keeps every note on relays you run.</p>
              </div>
            </details>
            ) : null}
        </section>
        {formError ? (
          <p id="setup-error" className="error" role="alert" tabIndex={-1}>{formError}</p>
        ) : null}
        </div>
        <div className="profile-actions">
          <Button type="button" variant="outline" data-testid="setup-back" onClick={back}>Back</Button>
          {phase === "identity" ? (
            <Button ref={continueRef} type="submit" variant="primary" data-testid="setup-continue">Continue</Button>
          ) : (
            <Button ref={continueRef} type="submit" variant="primary" data-testid="save-profile" disabled={pending}>Save profile</Button>
          )}
        </div>
          </>
        )}
      </form>
      </div>
      <ConfirmSheet
        open={askPublic}
        onOpenChange={(open) => {
          setAskPublic(open);
          if (!open) {
            window.requestAnimationFrame(() => {
              window.requestAnimationFrame(() => document.getElementById("public-switch")?.focus());
            });
          }
        }}
        title={`Allow public relays for ${label.trim() || "this profile"}?`}
        description="Notes scheduled for this profile can then go to public relays, where anyone can read them. A deletion request later may not remove them."
        confirmLabel="Allow public relays"
        cancelLabel="Keep them off"
        onConfirm={() => setAllowPublic(true)}
      />
    </>
  );
}

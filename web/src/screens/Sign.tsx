import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { Button, EmptyState, Input } from "@macro88/ui";
import { api, cancelBrowserSign, signWithBrowser, type Item, type Nip46Info, type Profile } from "../api";
import { plainError } from "../errors";
import { formatQueueWhen, localZoneLabel } from "../format";
import { usePendingSurface } from "../pending";
import { signBunkerView, signerIntent, type BunkerQuery } from "../sign-bunker";
import { InlineError, LoadingBlock } from "../states";
import "../theme/sign.css";
import { showCheck } from "../theme/motion";
import { notifyError, notifySuccess } from "../toasts";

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

async function copyConnectUri(button: HTMLButtonElement): Promise<void> {
  const field = document.getElementById("sign-connect-uri");
  const text = field instanceof HTMLInputElement ? field.value.trim() : "";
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
  window.requestAnimationFrame(() => {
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

export function Sign({ profile }: { profile: Profile }) {
  const queryClient = useQueryClient();
  const items = useQuery({
    queryKey: ["items", profile.id],
    queryFn: () => api<Item[]>(`/api/items?profileId=${profile.id}`),
  });
  const waiting = (items.data ?? []).filter((item) => item.status === "approved");
  const waitingKey = waiting.map((item) => item.id).join("|");
  const [selected, setSelected] = useState<string[]>([]);
  useEffect(() => {
    setSelected(waitingKey ? waitingKey.split("|") : []);
  }, [waitingKey]);
  const chosen = waiting.filter((item) => selected.includes(item.id));
  const steps = chosen.reduce((total, item) => total + (item.draft?.type === "thread" ? (item.draft.segments?.length ?? 1) : 1), 0);
  const allOn = waiting.length > 0 && chosen.length === waiting.length;
  const surface = usePendingSurface(items.isPending && !items.data);
  const info = useQuery({
    queryKey: ["nip46", profile.id],
    queryFn: () => api<Nip46Info>(`/api/nip46?profileId=${profile.id}`),
  });
  const [bunkerUri, setBunkerUri] = useState("");
  const [svg, setSvg] = useState("");
  const [status, setStatus] = useState("");
  const [step, setStep] = useState(0);
  const [listening, setListening] = useState(false);
  useEffect(() => {
    const value = info.data?.connectUri;
    if (!value) return;
    void QRCode.toString(value, { type: "svg", margin: 1, width: 220 }).then(setSvg);
  }, [info.data?.connectUri]);

  useEffect(() => cancelBrowserSign, []);
  const browser = useMutation({
    mutationFn: () =>
      signWithBrowser(
        profile.id,
        (index) => {
          setStep(index);
          setStatus(steps > 1 ? `Waiting for the signer. ${index} of ${steps}` : "Waiting for the signer");
        },
        selected,
        profile.pubkey,
      ),
    onSuccess: (count) => {
      const button = document.querySelector<HTMLElement>("[data-testid='sign-browser']");
      if (button) showCheck(button);
      setStatus(`Queued ${count}`);
      notifySuccess(`Queued ${count}.`);
      void queryClient.invalidateQueries();
    },
    onError: (error: Error) => {
      const plain = plainError(error);
      const httpSigner = window.location.protocol === "http:" && plain.detail.includes("no browser signer");
      const message = httpSigner ? "This page is HTTP. A browser extension that only runs on HTTPS will not appear here." : plain.message;
      setStatus(message);
      notifyError(message);
    },
  });
  const bunker = useMutation({
    mutationFn: () => api<{ count: number }>("/api/sign/nip46", { method: "POST", body: JSON.stringify({ profileId: profile.id }) }),
    onSuccess: (body) => {
      setStatus(`Bunker signed ${body.count}`);
      void queryClient.invalidateQueries();
    },
    onError: (error: Error) => {
      const plain = plainError(error);
      setStatus(plain.message);
      notifyError(plain.message);
    },
  });
  const pair = useMutation({
    mutationFn: () => api("/api/nip46/pair", { method: "POST", body: JSON.stringify({ profileId: profile.id, bunkerUri }) }),
    onSuccess: () => {
      setStatus("Paired");
      notifySuccess("Amber paired.");
      void queryClient.invalidateQueries();
    },
    onError: (error: Error) => {
      const plain = plainError(error);
      setStatus(plain.message);
      notifyError(plain.message);
    },
  });
  const awaitPair = useMutation({
    mutationFn: async () => {
      setListening(true);
      return api("/api/nip46/await", { method: "POST", body: JSON.stringify({ profileId: profile.id }) });
    },
    onSuccess: () => {
      setListening(false);
      setStatus("Paired");
      notifySuccess("Amber paired.");
      void queryClient.invalidateQueries();
    },
    onError: (error: Error) => {
      setListening(false);
      const plain = plainError(error);
      setStatus(plain.message);
      notifyError(plain.message);
    },
  });
  const disconnect = useMutation({
    mutationFn: () => api("/api/nip46/disconnect", { method: "POST", body: JSON.stringify({ profileId: profile.id }) }),
    onSuccess: () => {
      setListening(false);
      setStatus("Disconnected");
      void queryClient.invalidateQueries();
    },
  });

  useEffect(() => {
    if (!info.data || info.data.paired || !info.data.connectUri) {
      if (info.data?.paired) setListening(false);
      return;
    }
    let cancelled = false;
    setListening(true);
    void api("/api/nip46/await", { method: "POST", body: JSON.stringify({ profileId: profile.id }) })
      .then(() => {
        if (cancelled) return;
        setListening(false);
        setStatus("Paired");
        notifySuccess("Amber paired.");
        void queryClient.invalidateQueries();
      })
      .catch((error: Error) => {
        if (cancelled) return;
        setListening(false);
        const plain = plainError(error);
        if (!/did not connect in time/i.test(plain.message) && !/did not connect in time/i.test(plain.detail)) {
          setStatus(plain.message);
          notifyError(plain.message);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [info.data?.paired, info.data?.connectUri, profile.id, queryClient]);

  const bunkerQuery: BunkerQuery = info.data
    ? { state: "ready", paired: info.data.paired }
    : info.isError
      ? { state: "failed", message: info.error instanceof Error ? info.error.message : "The bunker status could not be loaded." }
      : { state: "pending" };
  const view = signBunkerView({
    intent: signerIntent(profile.signer.kind),
    query: bunkerQuery,
    listening: listening || awaitPair.isPending,
    httpPage: window.location.protocol === "http:",
    bunkerBusy: bunker.isPending,
  });
  const progress =
    browser.isPending || bunker.isPending
      ? steps > 1
        ? `Waiting for the signer. ${step} of ${steps}`
        : "Waiting for the signer"
      : status;
  const bunkerButton = (
    <Button
      type="button"
      variant={view.primary === "bunker" && view.phase === "paired" ? "primary" : "outline"}
      data-testid="sign-bunker"
      onClick={() => bunker.mutate()}
      disabled={!view.bunkerEnabled && !bunker.isPending}
      pending={bunker.isPending}
      aria-describedby={view.nextStep ? "bunker-next" : undefined}
    >
      Sign with bunker
    </Button>
  );
  const browserButton = (
    <Button type="button" variant={view.primary === "browser" ? "primary" : "outline"} data-testid="sign-browser" onClick={() => browser.mutate()} disabled={browser.isPending || chosen.length === 0}>
      {chosen.length === 1 ? "Sign note" : chosen.length > 1 ? `Sign ${chosen.length} notes` : "Sign notes"}
    </Button>
  );
  return (
    <section data-testid="sign" aria-label="Sign" className={`sign-layout${view.showPairing ? " is-pairing" : ""}`}>
      <div className="sign-hero">
        <h1 id="section-title" tabIndex={-1}>
          Sign
        </h1>
        <p className="page-kicker">{waiting.length === 0 ? "Nothing waiting" : `${waiting.length} waiting to be signed`}</p>
        <p className="sr" data-testid="sign-status" role="status">
          {progress || (waiting.length > 0 ? `${waiting.length} waiting to be signed.` : "")}
        </p>
        {items.isPending && !items.data && !surface.loading ? <p className="sr">Loading notes to sign</p> : null}
        <LoadingBlock pending={surface.loading} label="Loading notes to sign" />
        {surface.ready && !items.isError && waiting.length === 0 ? (
          <div data-testid="empty">
            <EmptyState title="Nothing is waiting to be signed.">
              {view.showPairing ? <p className="support">Pair Amber first, then schedule a note from Compose.</p> : null}
            </EmptyState>
          </div>
        ) : null}
        <div className="work-list">
          {waiting.length > 0 ? (
            <div className="work-head">
              <button
                type="button"
                role="checkbox"
                className={`check${allOn ? " on" : ""}`}
                aria-checked={allOn}
                aria-label="Select all"
                onClick={() => setSelected(allOn ? [] : waiting.map((item) => item.id))}
              >
                {allOn ? <CheckMark /> : null}
              </button>
              <span>Select all</span>
            </div>
          ) : null}
          {waiting.map((item) => {
            const on = selected.includes(item.id);
            return (
              <article key={item.id} className="work-row">
                <button
                  type="button"
                  role="checkbox"
                  className={`check${on ? " on" : ""}`}
                  aria-checked={on}
                  aria-label={`Select ${item.preview}`}
                  onClick={() => setSelected((current) => (current.includes(item.id) ? current.filter((id) => id !== item.id) : [...current, item.id]))}
                >
                  {on ? <CheckMark /> : null}
                </button>
                <div>
                  <div className="row-status">
                    <span className="status">Awaiting signature</span>
                    <time>
                      {item.fireAt[0] ? (
                        <>
                          <span className="when-unit">{formatQueueWhen(item.fireAt[0])}</span>
                          <span className="when-unit">{localZoneLabel(item.fireAt[0])}</span>
                        </>
                      ) : null}
                    </time>
                  </div>
                  <p className="note-lg">{item.preview}</p>
                </div>
              </article>
            );
          })}
        </div>
        {items.isError ? <InlineError error={items.error} fallback="The notes could not be loaded. Try again." /> : null}
        {browser.error || bunker.error || pair.error || awaitPair.error ? <InlineError error={browser.error ?? bunker.error ?? pair.error ?? awaitPair.error} /> : null}
        <div className="sign-off">
          <div className="ink-rule" aria-hidden="true" />
          {steps > 1 && (browser.isPending || bunker.isPending) ? (
            <div className="sign-progress" aria-hidden="true">
              <span style={{ transform: `scaleX(${steps === 0 ? 0 : step / steps})` }} />
            </div>
          ) : null}
          {view.nextStep ? (
            <p className="field-note" id="bunker-next" data-testid="bunker-next">
              {view.nextStep}
            </p>
          ) : null}
          {view.httpsWarning ? (
            <p className="field-note" data-testid="http-signer-note">
              This page is HTTP. A browser extension that only runs on HTTPS will not appear here.
            </p>
          ) : null}
          <div className="actions">{view.primary === "bunker" ? <>{bunkerButton}{browserButton}</> : <>{browserButton}{bunkerButton}</>}</div>
        </div>
      </div>
      <aside className="bunker-panel">
        <h2>Amber / bunker</h2>
        <p className="support" data-testid="bunker-support">
          {view.support}
        </p>
        {view.showPairing ? (
          <>
            {svg ? (
              <div data-testid="pair-qr" className="pair-qr" role="img" aria-label="Scan with Amber to pair" dangerouslySetInnerHTML={{ __html: svg.replace("<svg", '<svg aria-hidden="true" focusable="false"') }} />
            ) : null}
            {info.data?.connectUri ? (
              <>
                <label className="sign-connect" htmlFor="sign-connect-uri">
                  Nostr Connect URI
                  <input id="sign-connect-uri" readOnly spellCheck={false} autoComplete="off" value={info.data.connectUri} />
                </label>
                <div className="sign-copy">
                  <Button type="button" variant="outline" size="sm" data-testid="copy-connect-uri" onClick={(event) => void copyConnectUri(event.currentTarget)}>
                    Copy URI
                  </Button>
                  <span className="tip" role="status" data-testid="copy-connect-status" />
                </div>
              </>
            ) : null}
            <p className="field-note" data-testid="await-amber" role="status">
              {view.phase === "waiting" ? "Waiting for approval…" : "Ready to scan"}
            </p>
            <Button type="button" variant="outline" size="sm" data-testid="retry-amber" onClick={() => awaitPair.mutate()} disabled={awaitPair.isPending || listening}>
              Wait again
            </Button>
            <details className="bunker-advanced">
              <summary>Paste a bunker link instead</summary>
              <Input className="mono" label="Bunker link" data-testid="bunker-uri" placeholder="bunker://" value={bunkerUri} onChange={(event) => setBunkerUri(event.target.value)} />
              <div className="pair-row">
                <Button type="button" variant="outline" size="sm" data-testid="pair" onClick={() => pair.mutate()} disabled={!bunkerUri.trim() || pair.isPending}>
                  Pair
                </Button>
              </div>
            </details>
          </>
        ) : null}
        {view.phase === "paired" ? (
          <div className="pair-row">
            <Button type="button" variant="outline" size="sm" data-testid="disconnect" onClick={() => disconnect.mutate()} disabled={disconnect.isPending}>
              Disconnect
            </Button>
          </div>
        ) : null}
        <p className="bunker-status" data-testid="pair-state">
          {view.status}
        </p>
      </aside>
    </section>
  );
}

function CheckMark() {
  return (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12l5 5L20 7" />
    </svg>
  );
}

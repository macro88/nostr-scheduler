import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { Button, EmptyState, Input } from "@macro88/ui";
import { api, cancelBrowserSign, signWithBrowser, type Item, type Nip46Info, type Profile } from "../api";
import { plainError } from "../errors";
import { formatQueueWhen, localZoneLabel } from "../format";
import { usePendingSurface } from "../pending";
import { InlineError, LoadingBlock } from "../states";
import { showCheck } from "../theme/motion";
import { notifyError, notifySuccess } from "../toasts";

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
      signWithBrowser(profile.id, (index) => {
        setStep(index);
        setStatus(steps > 1 ? `Waiting for the signer. ${index} of ${steps}` : "Waiting for the signer");
      }, selected, profile.pubkey),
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
      setStatus("Disconnected");
      void queryClient.invalidateQueries();
    },
  });

  useEffect(() => {
    if (!info.data || info.data.paired || !info.data.connectUri) return;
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

  const progress =
    browser.isPending || bunker.isPending
      ? steps > 1
        ? `Waiting for the signer. ${step} of ${steps}`
        : "Waiting for the signer"
      : status;
  const unpaired = info.data && !info.data.paired;
  return (
    <section data-testid="sign" aria-label="Sign" className={`sign-layout${unpaired ? " is-pairing" : ""}`}>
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
              {unpaired ? <p className="support">Pair Amber first, then schedule a note from Compose.</p> : null}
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
        {browser.error || bunker.error || pair.error || awaitPair.error ? (
          <InlineError error={browser.error ?? bunker.error ?? pair.error ?? awaitPair.error} />
        ) : null}
        <div className="sign-off">
          <div className="ink-rule" aria-hidden="true" />
          {steps > 1 && (browser.isPending || bunker.isPending) ? (
            <div className="sign-progress" aria-hidden="true">
              <span style={{ transform: `scaleX(${steps === 0 ? 0 : step / steps})` }} />
            </div>
          ) : null}
          {window.location.protocol === "http:" ? (
            <p className="field-note" data-testid="http-signer-note">
              This page is HTTP. A browser extension that only runs on HTTPS will not appear here.
            </p>
          ) : null}
          <div className="actions">
            <Button type="button" variant="primary" data-testid="sign-browser" onClick={() => browser.mutate()} disabled={browser.isPending || chosen.length === 0}>
              {chosen.length === 1 ? "Sign note" : chosen.length > 1 ? `Sign ${chosen.length} notes` : "Sign notes"}
            </Button>
            <Button type="button" variant="outline" data-testid="sign-bunker" onClick={() => bunker.mutate()} disabled={!info.data?.paired || bunker.isPending}>
              Sign with bunker
            </Button>
          </div>
        </div>
      </div>
      <aside className="bunker-panel">
        <h2>Amber / bunker</h2>
        {unpaired ? (
          <>
            <p className="support">Open Amber → Applications → + and scan this code. Keep this page open while it connects.</p>
            {svg ? (
              <div data-testid="pair-qr" className="pair-qr" role="img" aria-label="Scan with Amber to pair" dangerouslySetInnerHTML={{ __html: svg.replace("<svg", '<svg aria-hidden="true" focusable="false"') }} />
            ) : null}
            <p className="field-note" data-testid="await-amber" role="status">
              {listening || awaitPair.isPending ? "Waiting for Amber…" : "Ready to scan"}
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
        ) : (
          <>
            <p className="support">A remote signer is paired for this profile.</p>
            <div className="pair-row">
              <Button type="button" variant="outline" size="sm" data-testid="disconnect" onClick={() => disconnect.mutate()} disabled={!info.data?.paired || disconnect.isPending}>
                Disconnect
              </Button>
            </div>
          </>
        )}
        <p className="bunker-status" data-testid="pair-state">
          {info.data?.paired ? "Paired" : listening || awaitPair.isPending ? "Waiting for Amber" : "Not paired"}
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

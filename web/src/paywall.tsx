import { useEffect, useRef, useState } from "react";
import { Button } from "@macro88/ui";
import { api } from "./api";

export type BillingState = {
  status: "active" | "unpaid";
  priceSats: number;
  invoice?: { paymentRequest: string; checkingId: string };
};

export function Paywall({ onActive }: { onActive: () => void }) {
  const notify = useRef(onActive);
  notify.current = onActive;
  const checking = useRef(false);
  const lastCopy = useRef("");
  const timer = useRef<number | undefined>(undefined);
  const [price, setPrice] = useState<number | null>(null);
  const [invoice, setInvoice] = useState("");
  const [message, setMessage] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  useEffect(() => {
    document.getElementById("paywall-title")?.focus();
    let cancel = false;
    void (async () => {
      const current = await api<BillingState>("/api/billing");
      if (cancel) return;
      if (current.status === "active") {
        notify.current();
        return;
      }
      setPrice(current.priceSats);
      if (current.invoice?.paymentRequest) {
        setInvoice(current.invoice.paymentRequest);
        return;
      }
      const issued = await api<BillingState>("/api/billing/invoice", { method: "POST", body: "{}" });
      if (cancel) return;
      setPrice(issued.priceSats);
      setInvoice(issued.invoice?.paymentRequest ?? "");
      if (!issued.invoice?.paymentRequest) setError("Could not load the invoice.");
    })().catch((caught: unknown) => {
      if (!cancel) setError(caught instanceof Error ? caught.message : "Could not load the invoice.");
    });
    return () => {
      cancel = true;
    };
  }, []);

  function reportCopy(ok: boolean): void {
    window.clearTimeout(timer.current);
    let text = ok ? "Copied" : "Copy failed";
    if (text === lastCopy.current) text += "\u00A0";
    lastCopy.current = text;
    window.requestAnimationFrame(() => setCopyStatus(text));
    timer.current = window.setTimeout(() => setCopyStatus(""), 2000);
  }

  async function copyInvoice(): Promise<void> {
    const field = document.getElementById("paywall-invoice");
    const text = field instanceof HTMLTextAreaElement ? field.value.trim() : "";
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      reportCopy(true);
    } catch {
      reportCopy(false);
    }
  }

  async function checkPayment(): Promise<void> {
    if (checking.current) return;
    checking.current = true;
    setPending(true);
    setError("");
    setMessage("");
    try {
      const next = await api<BillingState>("/api/billing/check", { method: "POST", body: "{}" });
      if (next.status === "active") {
        notify.current();
        return;
      }
      setMessage("Not paid yet.");
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : "Could not check the payment.");
    } finally {
      checking.current = false;
      setPending(false);
    }
  }

  const lead =
    price === null ? "Loading the invoice." : `Send ${price} sats from a Lightning wallet. Then check the payment.`;

  return (
    <>
      <header>
        <div className="brand-nav">
          <span className="wordmark">Scheduler</span>
        </div>
      </header>
      <main>
        <form
          className="profile-setup"
          data-testid="paywall"
          aria-labelledby="paywall-title"
          aria-busy={pending}
          onSubmit={(event) => event.preventDefault()}
        >
          <p className="page-kicker">Account</p>
          <h1 id="paywall-title" tabIndex={-1}>
            Pay the invoice
          </h1>
          <p className="setup-lead" id="paywall-hint">
            {lead}
          </p>
          <div className="pay-field">
            <label htmlFor="paywall-invoice">Lightning invoice</label>
            <textarea
              id="paywall-invoice"
              name="invoice"
              className="bolt11"
              readOnly
              rows={4}
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              autoComplete="off"
              value={invoice}
              aria-describedby="paywall-hint"
              data-testid="paywall-invoice"
              onFocus={(event) => event.currentTarget.select()}
            />
          </div>
          <div className="profile-actions">
            <span className="copy">
              <Button type="button" variant="outline" onClick={() => void copyInvoice()}>
                Copy invoice
              </Button>
              <span className="tip" role="status">
                {copyStatus}
              </span>
            </span>
            <Button type="button" variant="primary" data-testid="paywall-check" onClick={() => void checkPayment()}>
              Check payment
            </Button>
          </div>
          <p role="status" data-testid="paywall-status">
            {message}
          </p>
          {error ? <p role="alert">{error}</p> : null}
        </form>
      </main>
    </>
  );
}

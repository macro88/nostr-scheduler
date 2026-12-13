import type { LightningBilling, LightningInvoice } from "./types.ts";

function invoiceFrom(value: unknown): LightningInvoice {
  if (typeof value !== "object" || value === null) throw new Error("LNbits invoice was unreadable");
  const row = value as Record<string, unknown>;
  const paymentHash = row.payment_hash;
  const paymentRequest = row.payment_request;
  const checkingId = row.checking_id;
  if (typeof paymentHash !== "string" || paymentHash.length === 0) throw new Error("LNbits invoice was unreadable");
  if (typeof paymentRequest !== "string" || !paymentRequest.startsWith("ln")) throw new Error("LNbits invoice was unreadable");
  if (typeof checkingId !== "string" || checkingId.length === 0) throw new Error("LNbits invoice was unreadable");
  return { paymentHash, paymentRequest, checkingId };
}

function paidFrom(value: unknown): boolean {
  if (typeof value !== "object" || value === null) throw new Error("LNbits payment was unreadable");
  const paid = (value as Record<string, unknown>).paid;
  if (typeof paid !== "boolean") throw new Error("LNbits payment was unreadable");
  return paid;
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.ok) throw new Error(`LNbits request failed (${response.status})`);
  try {
    return (await response.json()) as unknown;
  } catch {
    throw new Error("LNbits response was unreadable");
  }
}

export function lnbitsBilling(input: { url: string; apiKey: string }): LightningBilling {
  const base = input.url.replace(/\/$/, "");
  const headers = { "X-Api-Key": input.apiKey, accept: "application/json" };
  return {
    async createInvoice(invoice): Promise<LightningInvoice> {
      const response = await fetch(`${base}/api/v1/payments`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ out: false, amount: invoice.amountSats, unit: "sat", memo: invoice.memo }),
        signal: AbortSignal.timeout(5_000),
      });
      return invoiceFrom(await readJson(response));
    },
    async isPaid(checkingId): Promise<boolean> {
      const response = await fetch(`${base}/api/v1/payments/${encodeURIComponent(checkingId)}`, {
        headers,
        signal: AbortSignal.timeout(5_000),
      });
      return paidFrom(await readJson(response));
    },
  };
}

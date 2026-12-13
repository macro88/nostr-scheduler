import type { AccountRow, AccountStore } from "../accounts/store.ts";
import type { BillingSetup } from "./config.ts";
import type { BillingView, LightningInvoice } from "./types.ts";

const inflight = new Map<string, Promise<BillingView>>();

export function billingView(billing: BillingSetup, account: AccountRow, invoice: LightningInvoice | null): BillingView {
  if (!billing.enforced) return { status: "active", priceSats: billing.priceSats };
  if (account.billingStatus !== "unpaid" || !invoice) {
    return { status: account.billingStatus, priceSats: billing.priceSats };
  }
  return {
    status: "unpaid",
    priceSats: billing.priceSats,
    invoice: { paymentRequest: invoice.paymentRequest, checkingId: invoice.checkingId },
  };
}

async function createInvoice(billing: BillingSetup, accounts: AccountStore, account: AccountRow): Promise<BillingView> {
  const existing = accounts.invoiceFor(account.masterPubkey);
  if (existing) return billingView(billing, account, existing);
  const created = await billing.adapter.createInvoice({
    tenantId: account.tenantId,
    amountSats: billing.priceSats,
    memo: `nostr-scheduler ${account.tenantId}`,
  });
  const raced = accounts.invoiceFor(account.masterPubkey);
  if (raced) return billingView(billing, account, raced);
  accounts.saveInvoice(account.masterPubkey, created);
  return billingView(billing, account, created);
}

export function issueInvoice(billing: BillingSetup, accounts: AccountStore, account: AccountRow): Promise<BillingView> {
  if (!billing.enforced || account.billingStatus === "active") {
    return Promise.resolve(billingView(billing, account, null));
  }
  const key = account.masterPubkey;
  const current = inflight.get(key);
  if (current) return current;
  const run = createInvoice(billing, accounts, account).finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, run);
  return run;
}

export async function settlePayment(billing: BillingSetup, accounts: AccountStore, account: AccountRow): Promise<BillingView> {
  if (!billing.enforced || account.billingStatus === "active") {
    return billingView(billing, account, null);
  }
  const invoice = accounts.invoiceFor(account.masterPubkey);
  if (!invoice) return billingView(billing, account, null);
  const paid = await billing.adapter.isPaid(invoice.checkingId);
  if (!paid) return billingView(billing, account, invoice);
  const active = accounts.markActive(account.masterPubkey);
  return billingView(billing, active, null);
}

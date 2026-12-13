export type BillingStatus = "active" | "unpaid";

export type LightningInvoice = {
  paymentHash: string;
  paymentRequest: string;
  checkingId: string;
};

export type LightningBilling = {
  createInvoice(input: { tenantId: string; amountSats: number; memo: string }): Promise<LightningInvoice>;
  isPaid(checkingId: string): Promise<boolean>;
};

export type BillingView = {
  status: BillingStatus;
  priceSats: number;
  invoice?: { paymentRequest: string; checkingId: string };
};

export const nullBilling: LightningBilling = {
  async createInvoice(): Promise<LightningInvoice> {
    throw new Error("billing is not configured");
  },
  async isPaid(): Promise<boolean> {
    return true;
  },
};

export function openingBillingStatus(enforced: boolean): BillingStatus {
  return enforced ? "unpaid" : "active";
}

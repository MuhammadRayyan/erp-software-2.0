import type { FormType } from "./form-defaults-service";

/** Which defaults each document's "new" page actually reads. The editor shows only these. */
export interface FormDefaultFields {
  label: string;
  group: "Sales" | "Purchases" | "Inventory";
  /** Amounts include tax + default tax code. */
  prices?: { taxDirection: "sales" | "purchases" };
  /** Default line account. */
  account?: "sales" | "expense";
  /** Default payment term (due date). */
  paymentTerm?: boolean;
  /** Default notes text (documents without terms sections). */
  notes?: boolean;
}

export const FORM_DEFAULT_FIELDS: Record<FormType, FormDefaultFields> = {
  "sales-quote": { label: "Sales quote", group: "Sales", prices: { taxDirection: "sales" } },
  "sales-order": { label: "Sales order", group: "Sales", prices: { taxDirection: "sales" } },
  "sales-invoice": { label: "Sales invoice", group: "Sales", prices: { taxDirection: "sales" }, account: "sales", paymentTerm: true },
  "sales-credit-note": { label: "Sales credit note", group: "Sales", prices: { taxDirection: "sales" }, account: "sales" },
  "delivery-note": { label: "Delivery note", group: "Sales", notes: true },
  "purchase-quote": { label: "Purchase quote", group: "Purchases", prices: { taxDirection: "purchases" } },
  "purchase-order": { label: "Purchase order", group: "Purchases", prices: { taxDirection: "purchases" } },
  "purchase-invoice": { label: "Purchase invoice", group: "Purchases", prices: { taxDirection: "purchases" }, account: "expense", paymentTerm: true },
  "debit-note": { label: "Debit note", group: "Purchases", prices: { taxDirection: "purchases" }, account: "expense" },
  "goods-receipt": { label: "Goods receipt", group: "Inventory", notes: true },
  "stock-adjustment": { label: "Stock adjustment", group: "Inventory", notes: true },
};

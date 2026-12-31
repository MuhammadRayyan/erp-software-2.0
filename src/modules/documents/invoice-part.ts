import type { AmountBreakdown, OrderInvoiceMode } from "@/modules/documents/engine/order-invoicing-math";
import type { CarriedFrom } from "@/modules/custom-fields/carry-custom-fields";
import type { NamedDocument } from "@/components/documents/already-made";

/** What a new invoice or purchase invoice is made from. */
export type InvoiceSourceIds = { orderId?: string; quoteId?: string; proformaId?: string };

/** How much of it is invoiced, as chosen on top of the form. */
export type InvoicePartChoice = { mode: OrderInvoiceMode; value: string; amountIncludesVat: boolean };

/** What the form needs to ask that (`InvoicePartBar`). */
export type InvoicePartOf = {
  source: InvoiceSourceIds;
  /** "order", "quote" or "pro forma". */
  noun: string;
  number: string;
  /** Left to invoice, drafts taken off. */
  remaining: AmountBreakdown;
  amountsIncludeTax: boolean;
  currencyCode: string;
  minorUnit: number;
  /** What the form opened with. */
  start: InvoicePartChoice;
};

/** The lines of the chosen part, for the form, and what they come to. */
export type InvoicePart<Line> = { lines: Line[]; documentDiscountType: "none" | "percentage" | "fixed"; documentDiscountValue: string; preview: AmountBreakdown };

/** A new invoice filled in from its source; without lines when nothing is left of it. */
export type InvoiceStart<Input> = {
  initial: Input;
  /** Null when there is nothing to choose a part of. */
  partOf: InvoicePartOf | null;
  /** Said above the form. */
  notice: string;
  /** Invoices the source has already, without an order. */
  made: NamedDocument[];
  madeFrom: "quote" | "pro forma";
  customFieldsFrom: CarriedFrom;
  /** The source's own page, for the way back on top. */
  crumb: { label: string; path: string };
};

const MODES: readonly OrderInvoiceMode[] = ["remaining", "percentage", "amount"];
/** A choice as the browser sent it. */
export const cleanPartChoice = (choice: Partial<InvoicePartChoice> | undefined): InvoicePartChoice => ({
  mode: MODES.find((mode) => mode === choice?.mode) ?? "remaining",
  value: String(choice?.value ?? "").slice(0, 40),
  amountIncludesVat: choice?.amountIncludesVat === true,
});

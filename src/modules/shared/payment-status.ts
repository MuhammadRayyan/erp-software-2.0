import { getBusinessTodayIso } from "@/core/format";

export type PaymentStatus = "unpaid" | "partially_paid" | "paid" | "overdue";

/**
 * The one word for how far an invoice or a bill is paid (null until posted):
 * on its badge, in lists and their filter, in the tables of orders and quotes,
 * and in the steps under Details. The lists' SQL follows the same rule
 * (`pushInvoiceStatusConditions`, `SALES_PAID_FOREIGN_EXPR`).
 *
 * Money and credit that comes from elsewhere (another invoice's note, an
 * advance) pays it. A credit (debit) note on the invoice itself is no payment:
 * it lowers the balance and is named beside it (`ownNotesMinor`, part of
 * `settledMinor`). Nothing left to pay is "Paid", also when the notes alone did
 * that (owner, 14 December 2026).
 */
export function paymentStatusOf(invoice: { documentStatus: string; totalMinor: number; settledMinor: number; ownNotesMinor: number; dueDate: string }): PaymentStatus | null {
  if (invoice.documentStatus !== "posted") return null;
  if (invoice.totalMinor - invoice.settledMinor <= 0) return "paid";
  if (invoice.dueDate < getBusinessTodayIso()) return "overdue";
  return invoice.settledMinor - invoice.ownNotesMinor > 0 ? "partially_paid" : "unpaid";
}

import type { PayslipDraftLine } from "../services/pay-lines";
import { amountText } from "./money-text";

/** A payslip line as the form edits it: the amount as typed. */
export type PayslipFormLine = { itemId: string; type: "earnings" | "deduction"; description: string; accountId: string; amount: string; /** Days of unpaid leave. */ days: string; advanceId: string | null; /** The posted month it corrects. */ correctsPeriod?: string | null };

/** Used by the page (on the server) and the form (when the employee or month changes). */
export const payslipFormLines = (lines: readonly Omit<PayslipDraftLine, "itemKind">[], minorUnit: number): PayslipFormLine[] =>
  lines.map((line) => ({ itemId: line.itemId ?? "", type: line.type, description: line.description, accountId: line.accountId, amount: amountText(line.amountMinor, minorUnit), days: line.quantityMicros ? String(line.quantityMicros / 1_000_000) : "", advanceId: line.advanceId, correctsPeriod: line.correctsPeriod }));

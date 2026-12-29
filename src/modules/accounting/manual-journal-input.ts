import { z } from "zod";
import { LINE_DESCRIPTION_MAX } from "@/modules/documents/line-limits";

const amount = z.string().trim()
  .regex(/^(?:\d{1,12}(?:\.\d{1,6})?)?$/, "Enter a valid amount")
  .optional().default("");
const hasAmount = (value: string) => /[1-9]/.test(value);

/** A row left empty (the form starts with two) is skipped. */
export function isBlankJournalLine(line: { accountId?: string; description?: string; debit?: string; credit?: string }) {
  return !line.accountId && !line.description?.trim() && !hasAmount(line.debit ?? "") && !hasAmount(line.credit ?? "");
}

const manualJournalLineSchema = z.object({
  accountId: z.string().optional().default(""),
  description: z.string().trim().max(LINE_DESCRIPTION_MAX).optional().default(""),
  debit: amount,
  credit: amount,
  projectId: z.string().optional().default(""),
}).superRefine((line, context) => {
  if (isBlankJournalLine(line)) return;
  if (!line.accountId) context.addIssue({ code: "custom", path: ["accountId"], message: "Choose an account" });
  if (hasAmount(line.debit) && hasAmount(line.credit)) {
    context.addIssue({ code: "custom", path: ["credit"], message: "Enter a debit or a credit, not both" });
  } else if (!hasAmount(line.debit) && !hasAmount(line.credit)) {
    context.addIssue({ code: "custom", path: ["debit"], message: "Enter a debit or a credit" });
  }
});

export const manualJournalInputSchema = z.object({
  date: z.iso.date("Enter a valid date"),
  reference: z.string().trim().max(100).optional().default(""),
  narration: z.string().trim().max(500).optional().default(""),
  lines: z.array(manualJournalLineSchema).min(1, "Fill in at least one line").max(200),
  /** When editing: the version the form was opened on, so a change made meanwhile is not overwritten. */
  updatedAt: z.string().optional(),
  /** A new entry that clears a VAT period. */
  vatPeriodId: z.string().max(100).optional(),
});

export type ManualJournalInput = z.input<typeof manualJournalInputSchema>;
export type ManualJournalIntent = "draft" | "post";
export type ManualJournalStatus = "draft" | "posted" | "void";

export const emptyJournalLine = { accountId: "", description: "", debit: "", credit: "", projectId: "" };

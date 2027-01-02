import type { CREDIT_NOTE_REASON_CODES } from "@/modules/einvoicing/domain/codelists";

type Code = (typeof CREDIT_NOTE_REASON_CODES)[number]["code"];

/**
 * Why a credit note was made, in the words people choose from and the paper
 * prints; each written here once. The VAT law wants a reason on every tax
 * credit note (Executive Regulation, Article 60(1)(f)), e-invoice or not. The
 * codes are the official ones and go into the e-invoice only.
 */
const REASONS: Record<Code, string> = {
  "DL8.61.1.A": "Cancelled",
  "DL8.61.1.D": "Goods returned",
  "DL8.61.1.C": "Price lowered",
  "DL8.61.1.E": "VAT was wrong",
  "DL8.61.1.B": "Kind of supply changed",
  VD: "Volume discount",
};

export const CREDIT_REASON_OPTIONS = Object.entries(REASONS).map(([value, label]) => ({ value, label }));
export const CHOOSE_A_REASON = "Choose a reason.";

/** What the paper says: what was typed, else the chosen words. */
export const creditReasonText = (note: { reason?: string | null; code?: string | null }): string | null =>
  note.reason?.trim() || (note.code && Object.hasOwn(REASONS, note.code) ? REASONS[note.code as Code] : null);

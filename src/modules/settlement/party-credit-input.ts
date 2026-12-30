import { z } from "zod";
import { exchangeRateInputShape } from "@/modules/currency/currency-input";
import { positiveMoneySchema } from "@/core/validation/document-schemas";

export const applyNoteCreditInputSchema = z.object({
  noteId: z.string().trim().min(1, "Choose a credit note"),
  documentId: z.string().trim().min(1, "Choose an invoice"),
  amount: positiveMoneySchema,
});

export type ApplyNoteCreditInput = z.input<typeof applyNoteCreditInputSchema>;

export const creditSourceKindSchema = z.enum(["payment", "note"]);

export const applyPartyCreditInputSchema = z.object({
  sourceKind: creditSourceKindSchema,
  sourceId: z.string().trim().min(1, "Choose the money to use"),
  documentId: z.string().trim().min(1, "Choose an invoice"),
  amount: positiveMoneySchema,
});

/** What one click put on an invoice, to take exactly that off again. */
export const usedCreditSchema = z.array(z.object({ kind: creditSourceKindSchema, allocationId: z.string().min(1), amountMinor: z.number().int().positive() })).min(1).max(500);

export type ApplyPartyCreditInput = z.input<typeof applyPartyCreditInputSchema>;

/** What a refund's date, account, rate and wording have in common, however its credits are given. */
const refundHeaderShape = {
  ...exchangeRateInputShape,
  /** Without one, the currency of the credit it pays back. */
  currencyCode: z.string().trim().toUpperCase().length(3).optional(),
  date: z.iso.date("Enter a valid refund date"),
  bankAccountId: z.string().trim().min(1, "Choose a Bank or Cash account"),
  reference: z.string().trim().max(100).optional().default(""),
  description: z.string().trim().max(300).optional().default(""),
};

/**
 * A refund: one party's credit paid back, taken from one or more receipts /
 * payments (`sourceKind: "payment"`) and notes (`"note"`). `amount`, when
 * given, must be the sum of the lines.
 */
export const refundInputSchema = z.object({
  ...refundHeaderShape,
  partyId: z.string().trim().optional().default(""),
  amount: positiveMoneySchema.optional(),
  lines: z.array(z.object({
    sourceKind: creditSourceKindSchema,
    sourceId: z.string().trim().min(1, "Choose the credit to refund"),
    amount: positiveMoneySchema,
  })).min(1, "Choose the credit to refund"),
  /** Of an edit: what the form was opened with (refund-service.ts, `refundVersion`). */
  version: z.string().max(64).optional(),
});

export type RefundInput = z.input<typeof refundInputSchema>;
export type RefundData = z.output<typeof refundInputSchema>;

/**
 * A refund of one credit, as the Refund button on a receipt, payment or note
 * sends it. The credit is a note (`noteId`, or `sourceKind: "note"` with
 * `sourceId`) or the unallocated part of a receipt / supplier payment.
 */
export const partyRefundInputSchema = z.object({
  ...refundHeaderShape,
  sourceKind: creditSourceKindSchema.optional().default("note"),
  sourceId: z.string().trim().optional().default(""),
  noteId: z.string().trim().optional().default(""),
  amount: positiveMoneySchema,
}).refine((data) => Boolean(data.sourceId || data.noteId), { message: "Choose the credit to refund", path: ["sourceId"] })
  .transform(({ sourceKind, sourceId, noteId, amount, ...header }) => ({ ...header, amount, lines: [{ sourceKind, sourceId: sourceId || noteId, amount }] }));

export type PartyRefundInput = z.input<typeof partyRefundInputSchema>;

import { z } from "zod";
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
  sourceId: z.string().trim().min(1, "Choose the credit to apply"),
  documentId: z.string().trim().min(1, "Choose an invoice"),
  amount: positiveMoneySchema,
});

export type ApplyPartyCreditInput = z.input<typeof applyPartyCreditInputSchema>;

/**
 * A refund of party credit. The credit comes from a note (`noteId`, or
 * `sourceKind: "note"` with `sourceId`) or from the unallocated part of a
 * receipt / supplier payment (`sourceKind: "payment"` with `sourceId`).
 */
export const partyRefundInputSchema = z.object({
  sourceKind: creditSourceKindSchema.optional().default("note"),
  sourceId: z.string().trim().optional().default(""),
  noteId: z.string().trim().optional().default(""),
  date: z.iso.date("Enter a valid refund date"),
  bankAccountId: z.string().trim().min(1, "Choose a Bank or Cash account"),
  amount: positiveMoneySchema,
  exchangeRateToBase: z.string().trim().max(40).optional().default(""),
  exchangeRateDate: z.union([z.literal(""), z.iso.date()]).optional().default(""),
  exchangeRateSource: z.union([z.literal(""), z.enum(["Base", "Manual", "CBUAE"])]).optional().default(""),
  reference: z.string().trim().max(100).optional().default(""),
  description: z.string().trim().max(300).optional().default(""),
}).refine((data) => Boolean(data.sourceId || data.noteId), { message: "Choose the credit to refund", path: ["sourceId"] });

export type PartyRefundInput = z.input<typeof partyRefundInputSchema>;

import { versionInput } from "@/modules/shared/record-version-input";
import { z } from "zod";
import { exchangeRateInputShape } from "@/modules/currency/currency-input";
import { normalizeTrnInput, validateUaeTrn } from "@/modules/tax/trn-validation";
import { emirates } from "@/modules/tax/uae-vat-config";

const optionalUuid = z.union([z.literal(""), z.string().uuid()]).optional().default("");
const positiveMoney = z.string().trim()
  .regex(/^\d{1,12}(?:\.\d{1,6})?$/, "Enter a valid positive amount")
  .refine((value) => Number(value) > 0, "Amount must be greater than zero");

export const bankTransactionInputSchema = z.object({
  version: versionInput,
  bankAccountId: z.string().uuid("Choose a bank or cash account"),
  date: z.iso.date("Enter a valid transaction date"),
  /** Empty: the transaction's own date, whatever it is changed to. */
  taxDate: z.union([z.literal(""), z.iso.date("Enter a valid tax date")]).optional().default(""),
  supplyEmirate: z.union([z.literal(""), z.enum(emirates)]).optional().default(""),
  type: z.enum(["money_in", "money_out"]),
  /** Who the money is from or for: neither a customer nor a supplier here, so just a name. */
  contactName: z.string().trim().max(200).optional().default(""),
  /** Of an expense with VAT: the supplier's, as on the receipt that proves the claim. */
  contactTrn: z.string().trim().max(50).refine((value) => !value || validateUaeTrn(value).validFormat, "A TRN has 15 digits and starts with 1")
    .transform((value) => (value ? normalizeTrnInput(value) : "")).optional().default(""),
  reference: z.string().trim().max(100).optional().default(""),
  /** The form asks for it on the lines only; empty here: what the first described line says. */
  description: z.string().trim().max(300).optional().default(""),
  statementLineId: optionalUuid,
  /** Of an account in another currency; empty: the one that counts on the date. */
  exchangeRateToBase: exchangeRateInputShape.exchangeRateToBase,
  exchangeRateDate: exchangeRateInputShape.exchangeRateDate,
  exchangeRateSource: exchangeRateInputShape.exchangeRateSource,
  lines: z.array(z.object({
    accountId: z.string().min(1, "Choose an account"),
    taxCodeId: z.string().min(1, "Choose a tax code"),
    projectId: optionalUuid,
    /** Empty: it is for what the first described line says. */
    description: z.string().trim().max(300).optional().default(""),
    amount: positiveMoney,
  })).min(1, "Add at least one line").max(50),
}).superRefine((data, context) => {
  if (!data.description && !data.lines.some((line) => line.description)) context.addIssue({ code: "custom", path: ["lines", 0, "description"], message: "Enter a description" });
}).transform((data) => {
  const description = data.description || data.lines.find((line) => line.description)?.description || "";
  return { ...data, description, lines: data.lines.map((line) => ({ ...line, description: line.description || description })) };
});

export type BankTransactionInput = z.input<typeof bankTransactionInputSchema>;
export type BankTransactionIntent = "draft" | "post";

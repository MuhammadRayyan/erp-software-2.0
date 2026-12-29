import { versionInput } from "@/modules/shared/record-version-input";
import { z } from "zod";
import { emirates } from "@/modules/tax/uae-vat-config";

const optionalUuid = z.union([z.literal(""), z.string().uuid()]).optional().default("");
const positiveMoney = z.string().trim()
  .regex(/^\d{1,12}(?:\.\d{1,6})?$/, "Enter a valid positive amount")
  .refine((value) => Number(value) > 0, "Amount must be greater than zero");

export const bankTransactionInputSchema = z.object({
  version: versionInput,
  bankAccountId: z.string().uuid("Choose a bank or cash account"),
  date: z.iso.date("Enter a valid transaction date"),
  taxDate: z.union([z.literal(""), z.iso.date("Enter a valid tax date")]).optional().default(""),
  supplyEmirate: z.union([z.literal(""), z.enum(emirates)]).optional().default(""),
  type: z.enum(["money_in", "money_out"]),
  /** Who the money is from or for: neither a customer nor a supplier here, so just a name. */
  contactName: z.string().trim().max(200).optional().default(""),
  reference: z.string().trim().max(100).optional().default(""),
  description: z.string().trim().min(1, "Enter a description").max(300),
  statementLineId: optionalUuid,
  lines: z.array(z.object({
    accountId: z.string().min(1, "Choose an account"),
    taxCodeId: z.string().min(1, "Choose a tax code"),
    projectId: optionalUuid,
    /** Empty: the line is for what the description above says. */
    description: z.string().trim().max(300).optional().default(""),
    amount: positiveMoney,
  })).min(1, "Add at least one line").max(50),
}).transform((data) => ({ ...data, lines: data.lines.map((line) => ({ ...line, description: line.description || data.description })) }));

export type BankTransactionInput = z.input<typeof bankTransactionInputSchema>;
export type BankTransactionIntent = "draft" | "post";

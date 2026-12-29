import { versionInput } from "@/modules/shared/record-version-input";
import { z } from "zod";
import { isValidIban, normalizeIban } from "./iban";

export const bankAccountInputSchema = z.object({
  version: versionInput,
  name: z.string().trim().min(1, "Enter an account name").max(120),
  accountCode: z.string().trim().max(40).optional().default(""),
  bankName: z.string().trim().max(120).optional().default(""),
  accountNumberMasked: z.string().trim().max(40).optional().default(""),
  /** Full IBAN shown to customers as the payment account on invoices. */
  iban: z.string().transform(normalizeIban).pipe(z.union([z.literal(""), z.string().refine(isValidIban, "Enter a valid IBAN (UAE: AE + 21 digits)")])).optional().default(""),
  /** SWIFT/BIC code, printed with the IBAN for payments from abroad. */
  swiftBic: z
    .string()
    .transform((value) => value.replace(/\s+/g, "").toUpperCase())
    .pipe(z.union([z.literal(""), z.string().regex(/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/, "Enter a valid SWIFT/BIC (8 or 11 characters)")]))
    .optional()
    .default(""),
  currencyCode: z.string().trim().length(3, "Use a three-letter currency code").transform((value) => value.toUpperCase()),
  /**
   * The GL account the balance lives in. Left empty on a new account, a ledger
   * is picked or created automatically (Bank for bank accounts, Cash for cash).
   */
  ledgerAccountId: z.string().optional().default(""),
  isCashAccount: z.boolean().default(false),
  isActive: z.boolean().default(true),
});

export type BankAccountInput = z.input<typeof bankAccountInputSchema>;

/** What the Accounts screens accept: a bank account must carry an IBAN. */
export const bankAccountFormSchema = bankAccountInputSchema.superRefine((data, ctx) => {
  if (!data.isCashAccount && !data.iban) {
    ctx.addIssue({ code: "custom", path: ["iban"], message: "Enter the IBAN" });
  }
});

import { versionInput } from "@/modules/shared/record-version-input";
import { z } from "zod";
import { isValidIban, normalizeIban } from "./iban";

const startingBalanceFields = {
  /** In the account's own currency; a minus for money owed (a credit card, an overdraft). */
  amount: z.string().trim().max(30),
  date: z.iso.date("Choose the day"),
  /** Base currency for one of the account's; only in another currency. */
  rate: z.string().trim().max(30),
};
/** `opened`: what the form opened with. The balance is only written when it was changed there. */
const startingBalanceSchema = z.object({ ...startingBalanceFields, opened: z.object(startingBalanceFields).optional() });
export type StartingBalanceInput = z.infer<typeof startingBalanceSchema>;

export const bankAccountInputSchema = z.object({
  version: versionInput,
  name: z.string().trim().min(1, "Enter an account name").max(120),
  accountCode: z.string().trim().max(40).optional().default(""),
  bankName: z.string().trim().max(120).optional().default(""),
  accountNumberMasked: z.string().trim().max(40).optional().default(""),
  /** Full IBAN shown to customers as the payment account on invoices. A card has none, nor an account in India or the US: a number that doesn't start with a country is taken as it is. */
  iban: z.string().max(60).transform(normalizeIban).refine((value) => !/^[A-Z]{2}/.test(value) || isValidIban(value), "Enter a valid IBAN (UAE: AE + 21 digits)").optional().default(""),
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
  /** Left out where the person may not change opening balances, and where nothing asks for it. */
  startingBalance: startingBalanceSchema.optional(),
});

export type BankAccountInput = z.input<typeof bankAccountInputSchema>;

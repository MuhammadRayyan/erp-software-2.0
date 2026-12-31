import "server-only";
import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { formatIban } from "@/modules/banking/iban";
import type { MissingBankDetails, PrintedBankDetails } from "./types";
import { typesThatPrint } from "./document-capabilities";

/** Documents a customer pays from: they print where to pay. */
const BANK_DETAIL_TYPES = new Set(typesThatPrint("bankAccount"));

type BankRow = { id: string; name: string; bank_name: string | null; account_number_masked: string | null; iban: string | null; swift_bic: string | null };

/**
 * The bank details a document prints, always from a bank account in Banking →
 * Accounts (never typed into a template) and only from the one that is chosen
 * (`chosenAccount`). Without an IBAN there it prints nothing: money must not be
 * sent to another account than the business chose.
 */
export function printedBankDetails(sqlite: Database.Database, documentType: string, documentId: string | null, accountHolder: string): PrintedBankDetails | undefined {
  const bank = chosenAccount(sqlite, documentType, documentId);
  if (!bank?.iban) return undefined;
  return {
    bankName: bank.bank_name || undefined,
    accountName: accountHolder || undefined,
    accountNumber: bank.account_number_masked || undefined,
    iban: formatIban(bank.iban),
    swiftBic: bank.swift_bic || undefined,
  };
}

/** Why a document that can print where to pay has nothing to print. */
export function missingBankDetails(sqlite: Database.Database, documentType: string, documentId: string | null): MissingBankDetails {
  const bank = chosenAccount(sqlite, documentType, documentId);
  if (bank) return { reason: "no-iban", id: bank.id, name: bank.name };
  const other = sqlite.prepare("SELECT id, name, is_active AS active FROM bank_accounts WHERE is_cash_account = 0 ORDER BY is_active DESC, name LIMIT 1").get() as { id: string; name: string; active: number } | undefined;
  if (!other) return { reason: "no-account" };
  return other.active ? { reason: "none-chosen" } : { reason: "inactive", id: other.id, name: other.name };
}

/** The invoice's payment bank account, else the default one (Settings → E-invoicing), else the bank account on the main bank ledger. */
function chosenAccount(sqlite: Database.Database, documentType: string, documentId: string | null): BankRow | undefined {
  if (!BANK_DETAIL_TYPES.has(documentType)) return undefined;
  const columns = "ba.id, ba.name, ba.bank_name, ba.account_number_masked, ba.iban, ba.swift_bic";
  const ofInvoice = documentType === "sales-invoice" && documentId ? sqlite.prepare("SELECT payment_bank_account_id FROM sales_invoices WHERE id = ?").pluck().get(documentId) as string | null | undefined : null;
  const chosenId = ofInvoice || (sqlite.prepare("SELECT default_payment_bank_account_id FROM business_einvoice_settings WHERE id = 'default'").pluck().get() as string | null | undefined);
  if (chosenId) return sqlite.prepare(`SELECT ${columns} FROM bank_accounts ba WHERE ba.id = ? AND ba.is_cash_account = 0`).get(chosenId) as BankRow | undefined;
  return sqlite.prepare(`SELECT ${columns} FROM bank_accounts ba
    INNER JOIN business_accounting_settings s ON s.id = 'default' AND s.default_bank_account_id = ba.ledger_account_id
    WHERE ba.is_cash_account = 0 AND ba.is_active = 1`).get() as BankRow | undefined;
}

/** The bank details a new document of this type would print (template previews). */
export function sampleBankDetails(businessId: string, userId: string, documentType: string, accountHolder: string) {
  return printedBankDetails(getBusinessDb(businessId, userId).sqlite, documentType, null, accountHolder);
}

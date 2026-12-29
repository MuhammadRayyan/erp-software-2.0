import "server-only";
import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { formatIban } from "@/modules/banking/iban";
import type { PrintedBankDetails } from "./types";
import { typesThatPrint } from "./document-capabilities";

/** Documents a customer pays from: they print where to pay. */
const BANK_DETAIL_TYPES = new Set(typesThatPrint("bankAccount"));

type BankRow = { id: string; name: string; bank_name: string | null; account_number_masked: string | null; iban: string | null; swift_bic: string | null };

/**
 * The bank details a document prints, always from a bank account in Banking →
 * Accounts (never typed into a template): the invoice's payment bank account,
 * else the default payment bank account (Settings → Tax → E-invoicing), else the
 * bank account on the main bank ledger. Nothing when none has an IBAN.
 */
export function printedBankDetails(sqlite: Database.Database, documentType: string, documentId: string | null, accountHolder: string): PrintedBankDetails | undefined {
  const bank = candidates(sqlite, documentType, documentId).find((row) => row.iban);
  if (!bank?.iban) return undefined;
  return {
    bankName: bank.bank_name || undefined,
    accountName: accountHolder || undefined,
    accountNumber: bank.account_number_masked || undefined,
    iban: formatIban(bank.iban),
    swiftBic: bank.swift_bic || undefined,
  };
}

/** Why a document that can print where to pay has nothing to print: the account that lacks its IBAN (none: there is no bank account to print). */
export function bankWithoutIban(sqlite: Database.Database, documentType: string, documentId: string | null): { id: string; name: string } | null {
  const [bank] = candidates(sqlite, documentType, documentId);
  return bank ? { id: bank.id, name: bank.name } : null;
}

/** The accounts a document could print, the first that applies in front. */
function candidates(sqlite: Database.Database, documentType: string, documentId: string | null): BankRow[] {
  if (!BANK_DETAIL_TYPES.has(documentType)) return [];
  const byId = (id: string | null | undefined) =>
    id ? (sqlite.prepare("SELECT id, name, bank_name, account_number_masked, iban, swift_bic FROM bank_accounts WHERE id = ? AND is_cash_account = 0").get(id) as BankRow | undefined) : undefined;
  const invoiceBank =
    documentType === "sales-invoice" && documentId
      ? (sqlite.prepare("SELECT payment_bank_account_id AS id FROM sales_invoices WHERE id = ?").get(documentId) as { id: string | null } | undefined)?.id
      : null;
  const defaultBank = (sqlite.prepare("SELECT default_payment_bank_account_id AS id FROM business_einvoice_settings WHERE id = 'default'").get() as { id: string | null } | undefined)?.id;
  const mainBank = sqlite
    .prepare(
      `SELECT ba.id, ba.name, ba.bank_name, ba.account_number_masked, ba.iban, ba.swift_bic FROM bank_accounts ba
       JOIN business_accounting_settings s ON s.id = 'default' AND s.default_bank_account_id = ba.ledger_account_id
       WHERE ba.is_cash_account = 0 AND ba.is_active = 1`,
    )
    .get() as BankRow | undefined;
  return [byId(invoiceBank), byId(defaultBank), mainBank].filter((row): row is BankRow => Boolean(row));
}

/** The bank details a new document of this type would print (template previews). */
export function sampleBankDetails(businessId: string, userId: string, documentType: string, accountHolder: string) {
  return printedBankDetails(getBusinessDb(businessId, userId).sqlite, documentType, null, accountHolder);
}

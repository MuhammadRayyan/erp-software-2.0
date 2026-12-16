import "server-only";
import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { formatIban } from "@/modules/banking/iban";
import type { PrintedBankDetails } from "./types";
import { typesThatPrint } from "./document-capabilities";

/** Documents a customer pays from: they print where to pay. */
const BANK_DETAIL_TYPES = new Set(typesThatPrint("bankAccount"));

type BankRow = { bank_name: string | null; account_number_masked: string | null; iban: string | null; swift_bic: string | null };

/**
 * The bank details a document prints, always from a bank account in Banking →
 * Accounts (never typed into a template): the invoice's payment bank account,
 * else the default payment bank account (Settings → Tax → E-invoicing), else the
 * bank account on the main bank ledger. Nothing when none has an IBAN.
 */
export function printedBankDetails(sqlite: Database.Database, documentType: string, documentId: string | null, accountHolder: string): PrintedBankDetails | undefined {
  if (!BANK_DETAIL_TYPES.has(documentType)) return undefined;
  const byId = (id: string | null | undefined) =>
    id ? (sqlite.prepare("SELECT bank_name, account_number_masked, iban, swift_bic FROM bank_accounts WHERE id = ? AND is_cash_account = 0").get(id) as BankRow | undefined) : undefined;
  const invoiceBank =
    documentType === "sales-invoice" && documentId
      ? (sqlite.prepare("SELECT payment_bank_account_id AS id FROM sales_invoices WHERE id = ?").get(documentId) as { id: string | null } | undefined)?.id
      : null;
  const defaultBank = (sqlite.prepare("SELECT default_payment_bank_account_id AS id FROM business_einvoice_settings WHERE id = 'default'").get() as { id: string | null } | undefined)?.id;
  const mainBank = sqlite
    .prepare(
      `SELECT ba.bank_name, ba.account_number_masked, ba.iban, ba.swift_bic FROM bank_accounts ba
       JOIN business_accounting_settings s ON s.id = 'default' AND s.default_bank_account_id = ba.ledger_account_id
       WHERE ba.is_cash_account = 0 AND ba.is_active = 1`,
    )
    .get() as BankRow | undefined;
  const bank = [byId(invoiceBank), byId(defaultBank), mainBank].find((row) => row?.iban);
  if (!bank?.iban) return undefined;
  return {
    bankName: bank.bank_name || undefined,
    accountName: accountHolder || undefined,
    accountNumber: bank.account_number_masked || undefined,
    iban: formatIban(bank.iban),
    swiftBic: bank.swift_bic || undefined,
  };
}

/** The bank details a new document of this type would print (template previews). */
export function sampleBankDetails(businessId: string, userId: string, documentType: string, accountHolder: string) {
  return printedBankDetails(getBusinessDb(businessId, userId).sqlite, documentType, null, accountHolder);
}

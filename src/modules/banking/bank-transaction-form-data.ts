import "server-only";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso, minorToDecimalString } from "@/core/format";
import { offeredAccounts } from "@/modules/accounting/services/account-service";
import { accountFits, accountsForUse } from "@/modules/accounting/services/account-use-service";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { correctedCopyRate } from "@/modules/currency/validation";
import { listProjectOptions } from "@/modules/projects/project-service";
import { cashInHand } from "./cash-in-hand";
import { moneyAccounts, ownerMoney, startingAccount } from "./money-accounts";
import type { BankTransactionInput } from "./bank-transaction-input";
import { bankTransactionApprovalLimits, bankTransactionToInput, getBankTransaction } from "./bank-transaction-service";
import { hasActionPermission } from "@/core/permissions/permissions";
import { scopeOfOtherMoney } from "./other-money-rights";
import { getStatementLine } from "./statement-service";

type TransactionRecord = NonNullable<ReturnType<typeof getBankTransaction>>;

/**
 * Everything the money in / money out form chooses from: only what saving
 * accepts. `posted`: the posted transaction being edited, which keeps an
 * account, tax code or project made inactive since.
 */
export function getBankTransactionFormData(businessId: string, userId: string, posted?: TransactionRecord) {
  const used = (column: string) => [...new Set((posted?.lines ?? []).flatMap((line) => (line[column] ? [String(line[column])] : [])))];
  const usedAccounts = used("account_id");
  const forUse = accountsForUse(getBusinessDb(businessId, userId).sqlite);
  const { sqlite } = getBusinessDb(businessId, userId);
  const bankAccounts = [...moneyAccounts(sqlite, posted && String(posted.transaction.bank_account_id)), ...ownerMoney(sqlite)];
  const currencies = new Set(bankAccounts.map((account) => account.currencyCode));
  return {
    bankAccounts,
    cash: cashInHand(businessId, userId),
    // Only of the currencies of the accounts, so usually none.
    rates: getCurrencySettings(businessId, userId).rates.filter((rate) => currencies.has(rate.currency_code))
      .map((rate) => ({ id: rate.id, currencyCode: rate.currency_code, rateDate: rate.rate_date, rateToBase: rate.rate_to_base, source: rate.source, sourceReference: rate.source_reference })),
    counterAccounts: offeredAccounts(businessId, userId, usedAccounts).filter((a) => usedAccounts.includes(a.id) || (a.isActive && accountFits("bank_transaction", forUse.get(a.id)!)))
      .map((a) => ({ id: a.id, name: a.name, type: a.type })),
    taxCodes: getActiveTaxCodes(businessId, userId, used("tax_code_id")).filter((code) => code.vatCategory),
    projects: listProjectOptions(businessId, userId, used("project_id")).map((p) => ({ id: p.id, code: p.code, name: p.name })),
    approvalLimits: bankTransactionApprovalLimits(businessId, userId),
  };
}
type FormData = ReturnType<typeof getBankTransactionFormData>;

/** Leaves out what the form no longer offers, so it is asked for instead of refused when saving. */
export function offeredInput(input: BankTransactionInput, { bankAccounts, counterAccounts, taxCodes, projects }: FormData): BankTransactionInput {
  const offered = (rows: readonly { id: string }[], id = "") => (rows.some((row) => row.id === id) ? id : "");
  return {
    ...input,
    bankAccountId: offered(bankAccounts, input.bankAccountId),
    lines: input.lines.map((line) => ({ ...line, accountId: offered(counterAccounts, line.accountId), taxCodeId: offered(taxCodes, line.taxCodeId), projectId: offered(projects, line.projectId) })),
  };
}

/** A new one like `transactionId` (also a void one), for today: without the bank's reference, its bank line and its own emirate. */
export function copiedBankTransactionInput(businessId: string, userId: string, form: FormData, transactionId: string, type: BankTransactionInput["type"]): BankTransactionInput | null {
  const record = getBankTransaction(businessId, userId, transactionId);
  if (!record || record.transaction.type !== type || !hasActionPermission(businessId, userId, scopeOfOtherMoney(businessId, userId, transactionId), "view")) return null;
  const { transaction } = record;
  const date = getBusinessTodayIso();
  const input = bankTransactionToInput(record);
  return offeredInput({
    ...input,
    ...correctedCopyRate(getBusinessDb(businessId, userId).sqlite, {
      currencyCode: String(transaction.currency_code), exchangeRateSource: String(transaction.exchange_rate_source), exchangeRateDate: String(transaction.exchange_rate_date ?? transaction.date),
    }, date),
    date, taxDate: "", supplyEmirate: "", reference: "", statementLineId: "",
  }, form);
}

/** A new one's starting values: from a bank statement line, whose type, account and amount it takes, or from what was typed before. What it is for is left to say: no account is chosen. */
export function newBankTransactionInput(
  businessId: string,
  userId: string,
  { taxCodes }: Pick<FormData, "taxCodes">,
  start: { type: "money_in" | "money_out"; bankAccountId?: string; statementLineId?: string; date?: string; amount?: string; reference?: string; description?: string },
): BankTransactionInput {
  const line = start.statementLineId && hasActionPermission(businessId, userId, "banking", "view") ? getStatementLine(businessId, userId, start.statementLineId) : undefined;
  const type = line ? (line.amount_minor > 0 ? "money_in" : "money_out") : start.type;
  const date = line?.transaction_date ?? (start.date || getBusinessTodayIso());
  const description = line?.description ?? start.description ?? "";
  const bank = startingAccount(getBusinessDb(businessId, userId).sqlite, type, { from: line?.bank_account_id ?? start.bankAccountId });
  return {
    bankAccountId: line?.bank_account_id ?? bank?.id ?? "",
    date,
    taxDate: "",
    supplyEmirate: "",
    type,
    contactName: "",
    contactTrn: "",
    reference: line?.reference ?? start.reference ?? "",
    description,
    statementLineId: line?.id ?? "",
    lines: [{
      accountId: "",
      taxCodeId: taxCodes.find((tax) => tax.vatCategory === "out_of_scope")?.id ?? taxCodes[0]?.id ?? "",
      projectId: "",
      description: "",
      amount: line ? minorToDecimalString(Math.abs(line.amount_minor), bank?.currencyCode ?? undefined) : start.amount || "0.00",
    }],
  };
}

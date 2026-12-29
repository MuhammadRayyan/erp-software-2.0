import "server-only";
import { getBusinessTodayIso, minorToDecimalString } from "@/core/format";
import { listAccounts } from "@/modules/accounting/services/account-service";
import { getAccountingSettings } from "@/modules/accounting/services/accounting-settings-service";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { listProjects } from "@/modules/projects/project-service";
import { listBankAccounts } from "./bank-account-service";
import type { BankTransactionInput } from "./bank-transaction-input";
import { bankTransactionApprovalLimits } from "./bank-transaction-service";
import { getStatementLine } from "./statement-service";

/** Everything the money in / money out form chooses from. */
export function getBankTransactionFormData(businessId: string, userId: string) {
  const bankAccounts = listBankAccounts(businessId, userId, false).map((a) => ({ id: a.id, name: a.name, is_cash_account: a.is_cash_account, currency_code: a.currency_code }));
  const currencies = new Set(bankAccounts.map((account) => account.currency_code));
  return {
    bankAccounts,
    // Only of the currencies of the accounts, so usually none.
    rates: getCurrencySettings(businessId, userId).rates.filter((rate) => currencies.has(rate.currency_code))
      .map((rate) => ({ id: rate.id, currencyCode: rate.currency_code, rateDate: rate.rate_date, rateToBase: rate.rate_to_base, source: rate.source, sourceReference: rate.source_reference })),
    counterAccounts: listAccounts(businessId, userId).map((a) => ({ id: a.id, name: a.name, type: a.type, subtype: a.subtype })),
    taxCodes: getActiveTaxCodes(businessId, userId).filter((code) => code.vatCategory),
    projects: listProjects(businessId, userId).filter((p) => p.status !== "cancelled").map((p) => ({ id: p.id, code: p.code, name: p.name })),
    approvalLimits: bankTransactionApprovalLimits(businessId, userId),
  };
}

/** A new one's starting values: from a bank statement line, whose type, account and amount it takes, or from what was typed before. */
export function newBankTransactionInput(
  businessId: string,
  userId: string,
  { bankAccounts, counterAccounts, taxCodes }: ReturnType<typeof getBankTransactionFormData>,
  start: { type: "money_in" | "money_out"; bankAccountId?: string; statementLineId?: string; date?: string; amount?: string; reference?: string; description?: string; /** What the line is for is left to say: its account is chosen. */ blankLine?: boolean },
): BankTransactionInput {
  const line = start.statementLineId ? getStatementLine(businessId, userId, start.statementLineId) : undefined;
  const type = line ? (line.amount_minor > 0 ? "money_in" : "money_out") : start.type;
  const date = line?.transaction_date ?? (start.date || getBusinessTodayIso());
  const description = line?.description ?? start.description ?? "";
  const accountId = start.blankLine ? ""
    : type === "money_out" ? getAccountingSettings(businessId, userId).defaultPurchaseExpenseAccountId
      : counterAccounts.find((account) => account.type === "income")?.id ?? "";
  const bank = bankAccounts.find((account) => account.id === (line?.bank_account_id ?? start.bankAccountId)) ?? bankAccounts[0];
  return {
    bankAccountId: line?.bank_account_id ?? bank?.id ?? "",
    date,
    taxDate: "",
    supplyEmirate: "",
    type,
    contactName: "",
    reference: line?.reference ?? start.reference ?? "",
    description,
    statementLineId: line?.id ?? "",
    lines: [{
      accountId,
      taxCodeId: taxCodes.find((tax) => tax.vatCategory === "out_of_scope")?.id ?? taxCodes[0]?.id ?? "",
      projectId: "",
      description: "",
      amount: line ? minorToDecimalString(Math.abs(line.amount_minor), bank?.currency_code) : start.amount || "0.00",
    }],
  };
}

import { recordVersion } from "@/modules/shared/record-version";
import { PageHeader } from "@/components/page-header";
import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { getBusinessDb } from "@/core/db/business";
import { getStartingBalanceForForm } from "@/modules/banking/starting-balance-service";
import { BankAccountForm } from "@/modules/banking/bank-account-form";
import { bankAccountToInput, getBankAccount, isBankAccountCurrencyLocked } from "@/modules/banking/bank-account-service";
import { BANK_AND_CASH, deactivateQuestion } from "@/modules/banking/words";
import { listCurrencies } from "@/modules/currency/currency";
import { Breadcrumbs } from "@/components/breadcrumbs";

export default async function EditBankAccountPage({ params }: { params: Promise<{ businessId: string; accountId: string }> }) {
  const { businessId, accountId } = await params;
  const { user, access } = await requireModule(businessId, "banking");
  const account = getBankAccount(businessId, user.id, accountId);
  if (!account) notFound();
  const currencies = listCurrencies(getBusinessDb(businessId, user.id).sqlite).filter((currency) => currency.is_active || currency.code === account.currency_code).map((currency) => ({ code: currency.code, name: currency.name }));
  const starting = getStartingBalanceForForm(businessId, user.id, account.ledger_account_id);
  const title = account.is_cash_account ? "Edit cash account" : "Edit bank account";
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: BANK_AND_CASH, href: `/b/${businessId}/banking/accounts` }, { label: account.name, href: `/b/${businessId}/banking/accounts/${accountId}` }, { label: "Edit" }]} />
      <PageHeader title={title} />
      <BankAccountForm
        businessId={businessId}
        accountId={accountId}
        currencies={currencies}
        baseCurrency={access.business.currency}
        currencyLocked={isBankAccountCurrencyLocked(businessId, user.id, accountId)}
        deactivateNote={deactivateQuestion(account)}
        initial={{ ...bankAccountToInput(account), version: recordVersion(businessId, user.id, "bank_accounts", accountId), startingBalance: starting?.startingBalance }}
        dayIsShared={starting?.dayIsShared}
      />
    </div>
  );
}

import { BANK_AND_CASH } from "@/modules/banking/words";
import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { getBusinessDb } from "@/core/db/business";
import { getStartingBalanceForForm } from "@/modules/banking/starting-balance-service";
import { BankAccountForm } from "@/modules/banking/bank-account-form";
import { listCurrencies } from "@/modules/currency/currency";
import { Breadcrumbs } from "@/components/breadcrumbs";

export default async function NewBankAccountPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ type?: string }> }) {
  const { businessId } = await params;
  const { type } = await searchParams;
  const isCash = type === "cash";
  const { user, access } = await requireModule(businessId, "banking");
  const currencies = listCurrencies(getBusinessDb(businessId, user.id).sqlite, true).map((currency) => ({ code: currency.code, name: currency.name }));
  const starting = getStartingBalanceForForm(businessId, user.id, null);
  const title = isCash ? "New cash account" : "New bank account";
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: BANK_AND_CASH, href: `/b/${businessId}/banking/accounts` }, { label: title }]} />
      <PageHeader title={title} />
      <BankAccountForm
        key={isCash ? "cash" : "bank"}
        businessId={businessId}
        currencies={currencies}
        baseCurrency={access.business.currency}
        initial={{ name: "", accountCode: "", bankName: "", accountNumberMasked: "", iban: "", swiftBic: "", currencyCode: access.business.currency, ledgerAccountId: "", isCashAccount: isCash, isActive: true, startingBalance: starting?.startingBalance }}
        dayIsShared={starting?.dayIsShared}
      />
    </div>
  );
}

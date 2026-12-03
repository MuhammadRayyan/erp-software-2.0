import { requireModule } from "@/core/permissions/require-module";
import { getBusinessDb } from "@/core/db/business";
import { BankAccountForm } from "@/modules/banking/bank-account-form";
import { listCurrencies } from "@/modules/currency/currency";
import { Breadcrumbs } from "@/components/breadcrumbs";

export default async function NewBankAccountPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ type?: string }> }) {
  const { businessId } = await params;
  const { type } = await searchParams;
  const isCash = type === "cash";
  const { user, access } = await requireModule(businessId, "banking");
  const currencies = listCurrencies(getBusinessDb(businessId, user.id).sqlite, true).map((currency) => ({ code: currency.code, name: currency.name }));
  const title = isCash ? "New Cash Account" : "New Bank Account";
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Accounts", href: `/b/${businessId}/banking/accounts` }, { label: title }]} />
      <div className="page-header"><div><h1 className="page-title">{title}</h1></div></div>
      <BankAccountForm
        key={isCash ? "cash" : "bank"}
        businessId={businessId}
        currencies={currencies}
        baseCurrency={access.business.currency}
        initial={{ name: "", accountCode: "", bankName: "", accountNumberMasked: "", iban: "", currencyCode: access.business.currency, ledgerAccountId: "", isCashAccount: isCash, isActive: true }}
      />
    </div>
  );
}

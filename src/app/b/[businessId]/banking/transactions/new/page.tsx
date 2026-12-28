import { PageHeader } from "@/components/page-header";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { requireModule } from "@/core/permissions/require-module";
import { BankTransactionForm } from "@/modules/banking/bank-transaction-form";
import { getBankTransactionFormData, newBankTransactionInput } from "@/modules/banking/bank-transaction-form-data";

export default async function NewBankTransactionPage({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ accountId?: string; statementLineId?: string; type?: string }>;
}) {
  const { businessId } = await params;
  const query = await searchParams;
  const { user, access } = await requireModule(businessId, "banking");
  const form = getBankTransactionFormData(businessId, user.id);
  const initial = newBankTransactionInput(businessId, user.id, form, { type: query.type === "money_in" ? "money_in" : "money_out", bankAccountId: query.accountId, statementLineId: query.statementLineId });
  const accounts = `/b/${businessId}/banking/accounts`;
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Accounts", href: accounts }, ...(initial.bankAccountId ? [{ label: "Bank account", href: `${accounts}/${initial.bankAccountId}` }] : []), { label: "New bank transaction" }]} />
      <PageHeader title="New bank transaction" />
      <BankTransactionForm businessId={businessId} currency={access.business.currency} {...form} initial={initial} />
    </div>
  );
}

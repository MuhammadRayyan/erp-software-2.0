import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { AccountManager } from "@/modules/accounting/components/account-manager";
import { listAccountsWithBalances } from "@/modules/accounting/services/account-service";

export const metadata = { title: "Chart of accounts" };

export default async function ChartOfAccountsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "accounting");
  const accounts = listAccountsWithBalances(businessId, user.id);
  return (
    <div className="page-container">
      <PageHeader title="Chart of accounts" description="Business-local accounts used by automated postings and financial reports." />
      <AccountManager businessId={businessId} accounts={accounts} currency={access.business.currency} />
    </div>
  );
}

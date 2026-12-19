import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { AccountManager } from "@/modules/accounting/components/account-manager";
import { listAccountsWithBalances } from "@/modules/accounting/services/account-service";
import { listAccountGroups } from "@/modules/accounting/services/account-group-service";

export const metadata = { title: "Chart of accounts" };

export default async function ChartOfAccountsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "accounting");
  const accounts = listAccountsWithBalances(businessId, user.id);
  const groups = listAccountGroups(businessId, user.id);
  return (
    <div className="page-container">
      <PageHeader title="Chart of accounts" />
      <AccountManager businessId={businessId} accounts={accounts} groups={groups} currency={access.business.currency} />
    </div>
  );
}

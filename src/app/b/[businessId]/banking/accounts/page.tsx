import { Landmark } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { listBankAccounts } from "@/modules/banking/bank-account-service";
import { BankAccountTable, type BankAccountRow } from "@/modules/banking/bank-account-table";
import { NewAccountMenu } from "@/modules/banking/new-account-menu";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";

export const metadata = {
  title: "Accounts",
};

export default async function BankAccountsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "banking");
  const accounts = listBankAccounts(businessId, user.id) as unknown as BankAccountRow[];
  const columnSnapshots = decodeColumnSnapshots(listPreferences(businessId, user.id));

  return (
    <div className="page-container">
      <PageHeader title="Accounts" description="Bank and cash accounts">
        <NewAccountMenu businessId={businessId} />
      </PageHeader>

      {accounts.length ? (
        <BankAccountTable
          businessId={businessId}
          baseCurrency={access.business.currency}
          accounts={accounts}
          serverSnapshot={columnSnapshots["bank-accounts"]}
        />
      ) : (
        <EmptyState
          icon={<Landmark className="mx-auto mb-3 size-7 text-muted-foreground" />}
          title="No accounts yet"
          action={<NewAccountMenu businessId={businessId} />}
        />
      )}
    </div>
  );
}

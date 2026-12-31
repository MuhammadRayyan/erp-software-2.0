import { BANK_AND_CASH } from "@/modules/banking/words";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { listBankAccounts } from "@/modules/banking/bank-account-service";
import { BankAccountTable, type BankAccountRow } from "@/modules/banking/bank-account-table";
import { NewAccountMenu } from "@/modules/banking/new-account-menu";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";

export const metadata = {
  title: BANK_AND_CASH,
};

export default async function BankAccountsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "banking");
  const accounts = listBankAccounts(businessId, user.id) as unknown as BankAccountRow[];
  const columnSnapshots = decodeColumnSnapshots(listPreferences(businessId, user.id));

  return (
    <div className="page-container">
      <PageHeader title={BANK_AND_CASH}>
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
          page="/banking/accounts"
          title="No accounts yet"
          action={<NewAccountMenu businessId={businessId} />}
        />
      )}
    </div>
  );
}

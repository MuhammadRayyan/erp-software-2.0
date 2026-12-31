import { EmptyState } from "@/components/empty-state";
import { LiveRefresh } from "@/components/live-refresh";
import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { listBankAccounts } from "@/modules/banking/bank-account-service";
import { listCashMovements } from "@/modules/banking/cash-movement-service";
import { CashMovementTable } from "@/modules/banking/cash-movement-table";
import { Button } from "@/components/ui/button";
import Link from "@/components/ui/link";
import { Plus } from "lucide-react";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";

export const metadata = { title: "Account transfers" };

export default async function CashMovementsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "banking");
  const add = <Button permission={["create", "post"]} asChild><Link href={`/b/${businessId}/banking/transfers/new`}><Plus className="size-4" /> New transfer</Link></Button>;
  const rows = listCashMovements(businessId, user.id);
  return (
    <div className="page-container">
      <LiveRefresh />
      <PageHeader title="Account transfers">
        {add}
      </PageHeader>
      {rows.length ? (
        <CashMovementTable
          businessId={businessId}
          rows={rows}
          accounts={listBankAccounts(businessId, user.id).map((account) => ({ id: account.id, name: account.name }))}
          serverSnapshot={decodeColumnSnapshots(listPreferences(businessId, user.id))["cash-movements"]}
        />
      ) : (
        <EmptyState page="/banking/transactions" title="No account transfers yet" action={add} />
      )}
    </div>
  );
}

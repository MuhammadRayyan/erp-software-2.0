import Link from "@/components/ui/link";
import { Plus } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { usesInventoryLocations } from "@/modules/inventory/inventory-location-service";
import { listStockAdjustments } from "@/modules/inventory/stock-adjustment-service";
import { StockAdjustmentTable, type StockAdjustmentRow } from "@/modules/inventory/stock-adjustment-table";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";

export const metadata = {
  title: "Stock adjustments",
};

export default async function StockAdjustmentsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "inventory");
  const rows = listStockAdjustments(businessId, user.id) as unknown as StockAdjustmentRow[];
  const columnSnapshots = decodeColumnSnapshots(listPreferences(businessId, user.id));

  const add = (
    <Button permission="create" asChild>
      <Link href={`/b/${businessId}/inventory/adjustments/new`}>
        <Plus className="size-4" /> New adjustment
      </Link>
    </Button>
  );

  return (
    <div className="page-container">
      <PageHeader
        title="Stock adjustments"
      >
        {add}
      </PageHeader>

      {rows.length ? (
        <StockAdjustmentTable
          businessId={businessId}
          currency={access.business.currency}
          rows={rows}
          usesLocations={usesInventoryLocations(businessId, user.id)}
          serverSnapshot={columnSnapshots["stock-adjustments"]}
        />
      ) : (
        <EmptyState
          page="/inventory/adjustments"
          title="No stock adjustments yet"
          description="Use an opening balance to record the stock you start with."
          action={add}
        />
      )}
    </div>
  );
}

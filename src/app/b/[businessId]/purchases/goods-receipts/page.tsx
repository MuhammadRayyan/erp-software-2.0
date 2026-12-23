import Link from "@/components/ui/link";
import { Plus } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { listGoodsReceipts } from "@/modules/inventory/goods-receipt-service";
import { GoodsReceiptTable, type GoodsReceiptRow } from "@/modules/inventory/goods-receipt-table";
import { usesInventoryLocations } from "@/modules/inventory/inventory-location-service";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { LiveRefresh } from "@/components/live-refresh";

export const metadata = { title: "Goods receipts" };

export default async function GoodsReceiptsPage({
  params,
}: {
  params: Promise<{ businessId: string }>;
}) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "goods-receipts");

  const rows = listGoodsReceipts(businessId, user.id) as unknown as GoodsReceiptRow[];
  const columnSnapshots = decodeColumnSnapshots(listPreferences(businessId, user.id));

  return (
    <div className="page-container">
      <LiveRefresh />
      <PageHeader
        title="Goods receipts"
      >
        <Button permission="create" asChild>
          <Link href={`/b/${businessId}/purchases/goods-receipts/new`}>
            <Plus className="size-4" /> New goods receipt
          </Link>
        </Button>
      </PageHeader>

      {rows.length ? (
        <GoodsReceiptTable
          businessId={businessId}
          rows={rows}
          usesLocations={usesInventoryLocations(businessId, user.id)}
          serverSnapshot={columnSnapshots["goods-receipts"]}
        />
      ) : (
        <EmptyState
          title="No goods receipts yet"
          description="Record a supplier receipt from a purchase order or directly."
          action={
            <Button permission="create" asChild>
              <Link href={`/b/${businessId}/purchases/goods-receipts/new`}>New goods receipt</Link>
            </Button>
          }
        />
      )}
    </div>
  );
}

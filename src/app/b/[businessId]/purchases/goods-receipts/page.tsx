import Link from "@/components/ui/link";
import { Plus } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { loadDocumentListParams } from "@/lib/list-query-params";
import { requireModule } from "@/core/permissions/require-module";
import { listDocuments } from "@/modules/documents/lists/document-list-sources";
import { GoodsReceiptTable } from "@/modules/inventory/goods-receipt-table";
import { usesInventoryLocations } from "@/modules/inventory/inventory-location-service";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { LiveRefresh } from "@/components/live-refresh";

export const metadata = { title: "Goods receipts" };

export default async function GoodsReceiptsPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "goods-receipts");

  const list = listDocuments("goods-receipt", businessId, user.id, await loadDocumentListParams(searchParams));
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

      {list.unfilteredTotal ? (
        <GoodsReceiptTable
          businessId={businessId}
          list={list}
          usesLocations={usesInventoryLocations(businessId, user.id)}
          serverSnapshot={columnSnapshots["goods-receipts"]}
        />
      ) : (
        <EmptyState page="/purchases/goods-receipts"
          title="No goods receipts yet"
          action={
            <Button permission="create" asChild>
              <Link href={`/b/${businessId}/purchases/goods-receipts/new`}>
                <Plus className="size-4" /> New goods receipt
              </Link>
            </Button>
          }
        />
      )}
    </div>
  );
}

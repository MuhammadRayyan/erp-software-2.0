import Link from "@/components/ui/link";
import { ClipboardPlus, Plus } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { listInventoryItems } from "@/modules/inventory/inventory-item-service";
import { keepsStock } from "@/modules/inventory/stock-use";
import { InventoryItemTable, type InventoryItemRow } from "@/modules/inventory/inventory-item-table";
import { CsvImportButton } from "@/modules/csv-import/csv-import-button";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";

export const metadata = {
  title: "Inventory items",
};

export default async function InventoryItemsPage({
  params,
}: {
  params: Promise<{ businessId: string }>;
}) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "inventory");
  const showStock = keepsStock(businessId, user.id);
  const rows = listInventoryItems(businessId, user.id, { withOutstanding: showStock }) as unknown as InventoryItemRow[];
  const columnSnapshots = decodeColumnSnapshots(listPreferences(businessId, user.id));

  return (
    <div className="page-container">
      <PageHeader
        title="Inventory items"
      >
        <CsvImportButton businessId={businessId} type="inventory_items" />
        {showStock && <Button press permission="create" asChild variant="secondary">
          <Link href={`/b/${businessId}/inventory/adjustments/new`}>
            <ClipboardPlus className="size-4" /> Adjust stock
          </Link>
        </Button>}
        <Button permission="create" asChild>
          <Link href={`/b/${businessId}/inventory/items/new`}>
            <Plus className="size-4" /> New item
          </Link>
        </Button>
      </PageHeader>

      {rows.length ? (
        <InventoryItemTable
          businessId={businessId}
          currency={access.business.currency}
          items={rows}
          showStock={showStock}
          serverSnapshot={columnSnapshots["inventory-items"]}
        />
      ) : (
        <EmptyState
          page="/inventory/items"
          title="No inventory items yet"
          action={
            <Button permission="create" asChild>
              <Link href={`/b/${businessId}/inventory/items/new`}>
                <Plus className="size-4" /> New item
              </Link>
            </Button>
          }
        />
      )}
    </div>
  );
}

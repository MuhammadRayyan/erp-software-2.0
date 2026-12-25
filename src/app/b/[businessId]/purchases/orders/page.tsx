import Link from "@/components/ui/link";
import { Plus, ShoppingCart } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { loadDocumentListParams } from "@/lib/list-query-params";
import { listDocuments } from "@/modules/documents/lists/document-list-sources";
import { PurchaseOrderTable } from "@/modules/purchase-orders/purchase-order-table";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { LiveRefresh } from "@/components/live-refresh";

export const metadata = { title: "Purchase orders" };
export const dynamic = "force-dynamic";

export default async function PurchaseOrdersPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "purchases");
  const list = listDocuments("purchase-order", businessId, user.id, await loadDocumentListParams(searchParams));
  // Saved column choices, so the list renders with them on any device.
  const columnSnapshots = decodeColumnSnapshots(listPreferences(businessId, user.id));

  return (
    <div className="page-container">
      <LiveRefresh />
      <PageHeader
        title="Purchase orders"
      >
        <Button permission="create" asChild>
          <Link href={`/b/${businessId}/purchases/orders/new`}>
            <Plus className="size-4" /> New purchase order
          </Link>
        </Button>
      </PageHeader>
      
      {list.unfilteredTotal ? (
        <PurchaseOrderTable businessId={businessId} list={list} serverSnapshot={columnSnapshots["purchase-orders"]} />
      ) : (
        <EmptyState
          icon={<ShoppingCart className="mx-auto mb-3 size-7 text-muted-foreground" />}
          title="No purchase orders yet"
          description="Create your first purchase order."
          action={
            <Button permission="create" asChild>
              <Link href={`/b/${businessId}/purchases/orders/new`}>
                <Plus className="size-4" /> New purchase order
              </Link>
            </Button>
          }
        />
      )}
    </div>
  );
}

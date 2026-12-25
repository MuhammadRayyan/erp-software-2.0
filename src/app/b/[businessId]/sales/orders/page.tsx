import Link from "@/components/ui/link";
import { Plus, ReceiptText } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { loadDocumentListParams } from "@/lib/list-query-params";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { SalesOrderTable } from "@/modules/sales-orders/sales-order-table";
import { listDocuments } from "@/modules/documents/lists/document-list-sources";
import { LiveRefresh } from "@/components/live-refresh";

export const metadata = { title: "Sales orders" };
export const dynamic = "force-dynamic";

export default async function OrderListPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "sales");
  const list = listDocuments("sales-order", businessId, user.id, await loadDocumentListParams(searchParams));
  const preferences = listPreferences(businessId, user.id);
  const columnSnapshots = decodeColumnSnapshots(preferences);

  return (
    <div className="page-container">
      <LiveRefresh />
      <PageHeader title="Sales orders">
        <Button permission="create" asChild>
          <Link href={`/b/${businessId}/sales/orders/new`}>
            <Plus className="size-4" /> New order
          </Link>
        </Button>
      </PageHeader>
      {list.unfilteredTotal ? (
        <SalesOrderTable
          businessId={businessId}
          list={list}
          serverSnapshot={columnSnapshots["sales-orders"]}
        />
      ) : (
        <EmptyState
          icon={<ReceiptText className="mx-auto mb-3 size-7 text-muted-foreground" />}
          title="No sales orders yet"
          description="Create your first sales order for a customer."
          action={
            <Button permission="create" asChild>
              <Link href={`/b/${businessId}/sales/orders/new`}>
                <Plus className="size-4" /> New order
              </Link>
            </Button>
          }
        />
      )}
    </div>
  );
}

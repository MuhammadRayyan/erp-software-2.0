import Link from "@/components/ui/link";
import { FileClock, Plus } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { loadDocumentListParams } from "@/lib/list-query-params";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { LiveRefresh } from "@/components/live-refresh";
import { PurchaseProformaTable } from "@/modules/purchase-proformas/proforma-table";
import { listDocuments } from "@/modules/documents/lists/document-list-sources";

export const metadata = { title: "Supplier pro formas" };
export const dynamic = "force-dynamic";

export default async function PurchaseProformaListPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "purchases");
  const list = listDocuments("purchase-proforma", businessId, user.id, await loadDocumentListParams(searchParams));
  const columnSnapshots = decodeColumnSnapshots(listPreferences(businessId, user.id));
  const newButton = (
    <Button permission="create" asChild>
      <Link href={`/b/${businessId}/purchases/proformas/new`}>
        <Plus className="size-4" /> New pro forma
      </Link>
    </Button>
  );

  return (
    <div className="page-container">
      <LiveRefresh />
      <PageHeader title="Supplier pro formas">{newButton}</PageHeader>
      {list.unfilteredTotal ? (
        <PurchaseProformaTable businessId={businessId} list={list} serverSnapshot={columnSnapshots["purchase-proformas"]} />
      ) : (
        <EmptyState
          icon={<FileClock className="mx-auto mb-3 size-7 text-muted-foreground" />}
          title="No supplier pro formas yet"
          description="Record a supplier's pro forma invoice and the advance you pay against it."
          action={newButton}
        />
      )}
    </div>
  );
}

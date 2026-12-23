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
import { SalesProformaTable } from "@/modules/sales-proformas/proforma-table";
import { listDocuments } from "@/modules/documents/lists/document-list-sources";

export const metadata = { title: "Pro forma invoices" };
export const dynamic = "force-dynamic";

export default async function SalesProformaListPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "sales");
  const list = listDocuments("sales-proforma", businessId, user.id, await loadDocumentListParams(searchParams));
  const columnSnapshots = decodeColumnSnapshots(listPreferences(businessId, user.id));
  const newButton = (
    <Button permission="create" asChild>
      <Link href={`/b/${businessId}/sales/proformas/new`}>
        <Plus className="size-4" /> New pro forma
      </Link>
    </Button>
  );

  return (
    <div className="page-container">
      <LiveRefresh />
      <PageHeader title="Pro forma invoices">{newButton}</PageHeader>
      {list.unfilteredTotal ? (
        <SalesProformaTable businessId={businessId} list={list} serverSnapshot={columnSnapshots["sales-proformas"]} />
      ) : (
        <EmptyState
          icon={<FileClock className="mx-auto mb-3 size-7 text-muted-foreground" />}
          title="No pro forma invoices yet"
          description="Ask a customer for an advance before the tax invoice."
          action={newButton}
        />
      )}
    </div>
  );
}

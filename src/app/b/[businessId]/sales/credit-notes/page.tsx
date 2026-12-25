import Link from "@/components/ui/link";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { FileMinus2, Plus } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { loadDocumentListParams } from "@/lib/list-query-params";
import { CreditNoteTable } from "@/modules/sales-credit-notes/credit-note-table";
import { listDocuments } from "@/modules/documents/lists/document-list-sources";
import { eInvoiceStatusesForList } from "@/modules/einvoicing/einvoice-service";
import { LiveRefresh } from "@/components/live-refresh";

export const metadata = { title: "Sales credit notes" };

export default async function CreditNotesPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "sales");
  const list = listDocuments("sales-credit-note", businessId, user.id, await loadDocumentListParams(searchParams));
  const columnSnapshots = decodeColumnSnapshots(listPreferences(businessId, user.id));

  return (
    <div className="page-container">
      <LiveRefresh />
      <PageHeader title="Sales credit notes">
        <Button permission="create" asChild>
          <Link href={`/b/${businessId}/sales/credit-notes/new`}>
            <Plus className="size-4" /> New credit note
          </Link>
        </Button>
      </PageHeader>
      {list.unfilteredTotal ? (
        <CreditNoteTable businessId={businessId} serverSnapshot={columnSnapshots["sales-credit-notes"]} list={list} eInvoiceStatuses={eInvoiceStatusesForList(businessId, user.id, "sales_credit_note", list.rows.map((note) => note.id))} />
      ) : (
        <EmptyState
          icon={<FileMinus2 className="mx-auto mb-3 size-7 text-muted-foreground" />}
          title="No sales credit notes yet"
          description="Create one from a posted invoice when a customer needs a credit."
        />
      )}
    </div>
  );
}

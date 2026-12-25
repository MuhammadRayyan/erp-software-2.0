import Link from "@/components/ui/link";
import { Plus, ReceiptText } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { loadDocumentListParams } from "@/lib/list-query-params";
import { listDocuments } from "@/modules/documents/lists/document-list-sources";
import { DebitNoteTable } from "@/modules/debit-notes/debit-note-table";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { LiveRefresh } from "@/components/live-refresh";

export const metadata = { title: "Debit notes" };

export default async function DebitNoteListPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "purchases");
  const list = listDocuments("debit-note", businessId, user.id, await loadDocumentListParams(searchParams));
  const columnSnapshots = decodeColumnSnapshots(listPreferences(businessId, user.id));

  return (
    <div className="page-container">
      <LiveRefresh />
      <PageHeader
        title="Debit notes"
      >
        <Button permission="create" asChild>
          <Link href={`/b/${businessId}/purchases/debit-notes/new`}>
            <Plus className="size-4" /> New debit note
          </Link>
        </Button>
      </PageHeader>
      {list.unfilteredTotal ? (
        <DebitNoteTable businessId={businessId} list={list} serverSnapshot={columnSnapshots["debit-notes"]} />
      ) : (
        <EmptyState
          icon={<ReceiptText className="mx-auto mb-3 size-7 text-muted-foreground" />}
          title="No debit notes yet"
          description="Create your first debit note."
          action={
            <Button permission="create" asChild>
              <Link href={`/b/${businessId}/purchases/debit-notes/new`}>
                <Plus className="size-4" /> New debit note
              </Link>
            </Button>
          }
        />
      )}
    </div>
  );
}

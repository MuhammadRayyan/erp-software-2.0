import Link from "@/components/ui/link";
import { Plus } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { loadDocumentListParams } from "@/lib/list-query-params";
import { requireModule } from "@/core/permissions/require-module";
import { listDocuments } from "@/modules/documents/lists/document-list-sources";
import { DeliveryNoteTable } from "@/modules/inventory/delivery-note-table";
import { usesInventoryLocations } from "@/modules/inventory/inventory-location-service";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { LiveRefresh } from "@/components/live-refresh";

export const metadata = { title: "Delivery notes" };

export default async function DeliveryNotesPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "delivery-notes");

  const list = listDocuments("delivery-note", businessId, user.id, await loadDocumentListParams(searchParams));
  const columnSnapshots = decodeColumnSnapshots(listPreferences(businessId, user.id));

  return (
    <div className="page-container">
      <LiveRefresh />
      <PageHeader title="Delivery notes">
        <Button permission="create" asChild>
          <Link href={`/b/${businessId}/sales/delivery-notes/new`}>
            <Plus className="size-4" /> New delivery note
          </Link>
        </Button>
      </PageHeader>
      {list.unfilteredTotal ? (
        <DeliveryNoteTable
          businessId={businessId}
          list={list}
          usesLocations={usesInventoryLocations(businessId, user.id)}
          serverSnapshot={columnSnapshots["delivery-notes"]}
        />
      ) : (
        <EmptyState
          title="No delivery notes yet"
          description="Create a delivery from a posted sales invoice or directly."
          action={
            <Button permission="create" asChild>
              <Link href={`/b/${businessId}/sales/delivery-notes/new`}>New delivery note</Link>
            </Button>
          }
        />
      )}
    </div>
  );
}

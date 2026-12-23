import Link from "@/components/ui/link";
import { Plus } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { listDeliveryNotes } from "@/modules/inventory/delivery-note-service";
import { DeliveryNoteTable, type DeliveryNoteRow } from "@/modules/inventory/delivery-note-table";
import { usesInventoryLocations } from "@/modules/inventory/inventory-location-service";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { LiveRefresh } from "@/components/live-refresh";

export const metadata = { title: "Delivery notes" };

export default async function DeliveryNotesPage({
  params,
}: {
  params: Promise<{ businessId: string }>;
}) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "delivery-notes");

  const rows = listDeliveryNotes(businessId, user.id) as unknown as DeliveryNoteRow[];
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
      {rows.length ? (
        <DeliveryNoteTable
          businessId={businessId}
          rows={rows}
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

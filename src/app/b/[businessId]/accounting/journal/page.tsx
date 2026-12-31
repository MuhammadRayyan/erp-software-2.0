import { showsOtherCurrencies } from "@/modules/currency/exchange-rate";
import Link from "@/components/ui/link";
import { Coins, Plus, SlidersHorizontal } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { loadDocumentListParams } from "@/lib/list-query-params";
import { requireModule } from "@/core/permissions/require-module";
import { listDocuments } from "@/modules/documents/lists/document-list-sources";
import { JournalTable } from "@/modules/accounting/components/journal-table";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";

export const metadata = { title: "Journal" };

export default async function JournalPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "accounting");
  const list = listDocuments("journal", businessId, user.id, await loadDocumentListParams(searchParams));
  const columnSnapshots = decodeColumnSnapshots(listPreferences(businessId, user.id));

  return (
    <div className="page-container">
      <PageHeader
        title="Journal"
      >
        <Button asChild variant="secondary">
          <Link href={`/b/${businessId}/accounting/find-and-recode`}>
            <SlidersHorizontal className="size-4" /> Find &amp; recode
          </Link>
        </Button>
        {showsOtherCurrencies(businessId, user.id) && <Button asChild variant="secondary">
          <Link href={`/b/${businessId}/accounting/fx-revaluation`}>
            <Coins className="size-4" /> FX revaluation
          </Link>
        </Button>}
        <Button asChild permission="create">
          <Link href={`/b/${businessId}/accounting/journal/new`}>
            <Plus className="size-4" /> New journal entry
          </Link>
        </Button>
      </PageHeader>

      {list.unfilteredTotal ? (
        <JournalTable
          businessId={businessId}
          currency={access.business.currency}
          list={list}
          serverSnapshot={columnSnapshots["journal-entries"]}
        />
      ) : (
        <EmptyState
          page="/accounting/journal"
          title="No journal entries yet"
          description="Entries appear here when you post invoices, receipts or payments."
        />
      )}
    </div>
  );
}

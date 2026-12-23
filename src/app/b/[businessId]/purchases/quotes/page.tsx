import Link from "@/components/ui/link";
import { Plus, FileText } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { loadDocumentListParams } from "@/lib/list-query-params";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { listDocuments } from "@/modules/documents/lists/document-list-sources";
import { PurchaseQuoteTable } from "@/modules/purchase-quotes/purchase-quote-table";
import { LiveRefresh } from "@/components/live-refresh";

export const metadata = { title: "Purchase quotes" };
export const dynamic = "force-dynamic";

export default async function PurchaseQuotesPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "purchases");
  const list = listDocuments("purchase-quote", businessId, user.id, await loadDocumentListParams(searchParams));
  const preferences = listPreferences(businessId, user.id);
  const columnSnapshots = decodeColumnSnapshots(preferences);

  return (
    <div className="page-container">
      <LiveRefresh />
      <PageHeader
        title="Purchase quotes"
      >
        <Button permission="create" asChild>
          <Link href={`/b/${businessId}/purchases/quotes/new`}>
            <Plus className="size-4" /> New purchase quote
          </Link>
        </Button>
      </PageHeader>
      {list.unfilteredTotal ? (
        <PurchaseQuoteTable
          businessId={businessId}
          list={list}
          serverSnapshot={columnSnapshots["purchase-quotes"]}
        />
      ) : (
        <EmptyState
          icon={<FileText className="mx-auto mb-3 size-7 text-muted-foreground" />}
          title="No purchase quotes yet"
          description="Create your first purchase quote."
          action={
            <Button permission="create" asChild>
              <Link href={`/b/${businessId}/purchases/quotes/new`}>
                <Plus className="size-4" /> New purchase quote
              </Link>
            </Button>
          }
        />
      )}
    </div>
  );
}

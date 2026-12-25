import Link from "@/components/ui/link";
import { Plus, ReceiptText } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { loadDocumentListParams } from "@/lib/list-query-params";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { LiveRefresh } from "@/components/live-refresh";
import { SalesQuoteTable } from "@/modules/sales-quotes/quote-table";
import { listDocuments } from "@/modules/documents/lists/document-list-sources";

export const metadata = { title: "Sales quotes" };
export const dynamic = "force-dynamic";

export default async function QuoteListPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "sales");
  const list = listDocuments("sales-quote", businessId, user.id, await loadDocumentListParams(searchParams));
  const preferences = listPreferences(businessId, user.id);
  const columnSnapshots = decodeColumnSnapshots(preferences);

  return (
    <div className="page-container">
      <LiveRefresh />
      <PageHeader title="Sales quotes">
        <Button permission="create" asChild>
          <Link href={`/b/${businessId}/sales/quotes/new`}>
            <Plus className="size-4" /> New quote
          </Link>
        </Button>
      </PageHeader>
      {list.unfilteredTotal ? (
        <SalesQuoteTable
          businessId={businessId}
          list={list}
          serverSnapshot={columnSnapshots["sales-quotes"]}
        />
      ) : (
        <EmptyState
          icon={<ReceiptText className="mx-auto mb-3 size-7 text-muted-foreground" />}
          title="No sales quotes yet"
          description="Create your first sales quote for a customer."
          action={
            <Button permission="create" asChild>
              <Link href={`/b/${businessId}/sales/quotes/new`}>
                <Plus className="size-4" /> New quote
              </Link>
            </Button>
          }
        />
      )}
    </div>
  );
}

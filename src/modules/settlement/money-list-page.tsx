import "server-only";

import { Plus } from "lucide-react";
import { MONEY_LISTS, type MoneyListName } from "@/components/documents/settlement-document-config";
import { EmptyState } from "@/components/empty-state";
import { LiveRefresh } from "@/components/live-refresh";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import Link from "@/components/ui/link";
import { requireModule } from "@/core/permissions/require-module";
import { loadDocumentListParams } from "@/lib/list-query-params";
import { listDocuments } from "@/modules/documents/lists/document-list-sources";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { MoneyDocumentTable } from "./money-document-table";
import { moneyKinds } from "./money-rights";

/** The Receipts or Payments page. It lists the kinds the person's modules let them see. */
export async function MoneyListPage({ list, params, searchParams }: {
  list: MoneyListName;
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "payments");
  const config = MONEY_LISTS[list];
  const page = listDocuments(list, businessId, user.id, await loadDocumentListParams(searchParams));
  // Offered to whoever the form opens for.
  const record = moneyKinds(businessId, user.id, access, list).allowed.length > 0 && (
    <Button permission="create" asChild>
      <Link href={`/b/${businessId}${config.basePath}/new`}>
        <Plus className="size-4" /> Record {config.noun}
      </Link>
    </Button>
  );

  return (
    <div className="page-container">
      <LiveRefresh />
      <PageHeader title={`${config.numberHeader}s`}>{record}</PageHeader>
      {page.unfilteredTotal ? (
        <MoneyDocumentTable
          list={list}
          businessId={businessId}
          baseCurrency={access.business.currency}
          page={page}
          serverSnapshot={decodeColumnSnapshots(listPreferences(businessId, user.id))[config.storageKey]}
        />
      ) : (
        <EmptyState page={config.basePath} title={`No ${config.nounPlural} yet`} action={record} />
      )}
    </div>
  );
}

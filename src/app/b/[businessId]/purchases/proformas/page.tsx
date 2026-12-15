import Link from "@/components/ui/link";
import { FileClock, Plus } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { DATE_PATTERN } from "@/lib/params";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { LiveRefresh } from "@/components/live-refresh";
import { PurchaseProformaTable } from "@/modules/purchase-proformas/proforma-table";
import { listPurchaseProformas } from "@/modules/purchase-proformas/proforma-service";

export const metadata = { title: "Supplier pro formas" };
export const dynamic = "force-dynamic";

export default async function PurchaseProformaListPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "purchases");
  const sp = await searchParams;
  const from = DATE_PATTERN.test(sp.from ?? "") ? sp.from : undefined;
  const to = DATE_PATTERN.test(sp.to ?? "") ? sp.to : undefined;
  const proformas = listPurchaseProformas(businessId, user.id, { from, to });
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
      {proformas.length ? (
        <PurchaseProformaTable businessId={businessId} proformas={proformas} serverSnapshot={columnSnapshots["purchase-proformas"]} />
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

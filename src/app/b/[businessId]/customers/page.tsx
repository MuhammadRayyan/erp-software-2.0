import Link from "@/components/ui/link";
import { ContactRound, Plus } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { ListPagination } from "@/components/list-pagination";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { getCustomFieldValuesForEntities, listedCustomFields } from "@/modules/custom-fields/custom-field-service";
import { CsvImportButton } from "@/modules/csv-import/csv-import-button";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { listCustomersPaginated } from "@/modules/customers/customer-service";
import { CustomerTable } from "@/modules/customers/customer-table";
import {
  buildPreservedSearchParams,
  loadDirectoryListParams,
  sanitizePage,
  sanitizePageSize,
} from "@/lib/list-query-params";
import { LiveRefresh } from "@/components/live-refresh";

export const metadata = { title: "Customers" };
export const dynamic = "force-dynamic";

export default async function CustomersPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "sales");
  const sp = await loadDirectoryListParams(searchParams);
  const page = sanitizePage(sp.page);
  const pageSize = sanitizePageSize(sp.pageSize, 50);
  const q = sp.q || undefined;
  const status = sp.status || undefined;
  const sort = sp.sort || undefined;
  const dir = sp.dir;

  const { rows: customers, summary, ...pagination } = listCustomersPaginated(businessId, user.id, {
    includeInactive: true,
    q,
    status,
    sort,
    dir,
    page,
    pageSize,
  });

  const customFields = listedCustomFields(businessId, user.id, "customer");

  const customValues = customers.length && customFields.length
    ? Object.fromEntries(getCustomFieldValuesForEntities(businessId, user.id, "customer", customers.map((customer) => customer.id)))
    : {};

  const columnSnapshots = decodeColumnSnapshots(listPreferences(businessId, user.id));
  const searchParamsUrl = buildPreservedSearchParams({
    q,
    status,
    sort,
    dir: sort ? dir : undefined,
    pageSize,
  });
  const hasAnyRecords = summary.unfilteredTotal > 0;
  const hasActiveFilters = Boolean(q || status);

  return (
    <div className="page-container">
      <LiveRefresh />
      <PageHeader
        title="Customers"
      >
        <CsvImportButton businessId={businessId} type="customers" />
        <Button permission="create" asChild>
          <Link href={`/b/${businessId}/customers/new`}>
            <Plus className="size-4" /> New customer
          </Link>
        </Button>
      </PageHeader>

      {hasAnyRecords || hasActiveFilters ? (
        <CustomerTable
          businessId={businessId}
          customers={customers}
          summary={summary}
          customFields={customFields}
          customValues={customValues}
          serverSnapshot={columnSnapshots["customers"]}
          footer={<ListPagination pathname={`/b/${businessId}/customers`} searchParams={searchParamsUrl} info={pagination} />}
        />
      ) : (
        <EmptyState
          icon={<ContactRound className="mx-auto mb-3 size-7 text-muted-foreground" />}
          title="No customers yet"
          description="Add your first customer."
          action={
            <Button permission="create" asChild>
              <Link href={`/b/${businessId}/customers/new`}>
                <Plus className="size-4" /> New customer
              </Link>
            </Button>
          }
        />
      )}
    </div>
  );
}
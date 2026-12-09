import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { getBusinessDb } from "@/core/db/business";
import { BackLink } from "@/components/back-link";
import {
  findRecodableLines,
  type FindLinesFilters,
  type RecodableSourceType,
} from "@/modules/accounting/services/find-and-recode-service";
import { FindAndRecodeView } from "@/modules/accounting/find-and-recode-view";

export const metadata = {
  title: "Find & recode transactions",
};

export default async function FindAndRecodePage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{
    sourceType?: string;
    dateFrom?: string;
    dateTo?: string;
    accountId?: string;
    taxCodeId?: string;
    projectId?: string;
    query?: string;
  }>;
}) {
  const { businessId } = await params;
  const search = await searchParams;
  const { user, access } = await requireModule(businessId, "accounting");
  const { sqlite } = getBusinessDb(businessId, user.id);

  const filters: FindLinesFilters = {
    sourceType: (search.sourceType as RecodableSourceType | "all") || "all",
    dateFrom: search.dateFrom || undefined,
    dateTo: search.dateTo || undefined,
    accountId: search.accountId || undefined,
    taxCodeId: search.taxCodeId || undefined,
    projectId: search.projectId || undefined,
    query: search.query || undefined,
  };

  const lines = findRecodableLines(businessId, user.id, filters);

  const accounts = sqlite
    .prepare("SELECT id, name, type, subtype FROM accounts WHERE is_active = 1 ORDER BY type, name")
    .all() as Array<{ id: string; name: string; type: string; subtype: string }>;

  const taxCodes = sqlite
    .prepare("SELECT id, name, rate_basis_points FROM tax_codes WHERE is_active = 1 ORDER BY name")
    .all() as Array<{ id: string; name: string; rate_basis_points: number }>;

  const projects = sqlite
    .prepare("SELECT id, code, name FROM projects WHERE is_active = 1 ORDER BY code")
    .all() as Array<{ id: string; code: string; name: string }>;

  return (
    <div className="page-container space-y-6">
      <BackLink href={`/b/${businessId}/accounting/journal`}>Journal entries</BackLink>
      <PageHeader title="Find & recode" description="Search transaction lines across sales invoices, purchase bills, bank entries, and journals to bulk reclassify GL accounts, tax codes, or projects." />

      <FindAndRecodeView
        businessId={businessId}
        initialLines={lines}
        initialFilters={filters}
        accounts={accounts}
        taxCodes={taxCodes}
        projects={projects}
        currency={access.business.currency}
      />
    </div>
  );
}

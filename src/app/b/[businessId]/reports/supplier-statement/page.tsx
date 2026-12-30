import { requireModule } from "@/core/permissions/require-module";
import { listSuppliers } from "@/modules/suppliers/supplier-service";
import { StatementReportPage } from "@/modules/reports/statement-report-page";

export default async function SupplierStatementPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ supplierId?: string; from?: string; to?: string; currency?: string }> }) {
  const { businessId } = await params;
  const { supplierId, ...filters } = await searchParams;
  const { user, access } = await requireModule(businessId, "purchase-reports");
  return <StatementReportPage business={access.business} userId={user.id} side="supplier" parties={listSuppliers(businessId, user.id)} partyId={supplierId} filters={filters} />;
}

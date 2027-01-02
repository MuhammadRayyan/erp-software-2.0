import { requireModule } from "@/core/permissions/require-module";
import { listCustomers } from "@/modules/customers/customer-service";
import { StatementReportPage } from "@/modules/reports/statement-report-page";

export default async function CustomerStatementPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ customerId?: string; from?: string; to?: string; currency?: string }> }) {
  const { businessId } = await params;
  const { customerId, ...filters } = await searchParams;
  const { user, access } = await requireModule(businessId, "sales-reports");
  return <StatementReportPage business={access.business} userId={user.id} side="customer" parties={listCustomers(businessId, user.id)} partyId={customerId} filters={filters} />;
}

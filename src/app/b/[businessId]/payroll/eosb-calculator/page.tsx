import { PageHeader } from "@/components/page-header";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { getBaseCurrency } from "@/modules/currency/currency";
import { listEmployeesForSettlement } from "@/modules/payroll/services/employee-service";
import { EosbClient } from "./eosb-client";

export const metadata = { title: "End of service" };

export default async function EosbCalculatorPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ employeeId?: string }> }) {
  const { businessId } = await params;
  const { employeeId = "" } = await searchParams;
  const { user } = await requireModule(businessId, "payroll");
  const currency = getBaseCurrency(getBusinessDb(businessId, user.id).sqlite);
  return (
    <div className="page-container">
      <PageHeader title="End of service" />
      <EosbClient businessId={businessId} employees={listEmployeesForSettlement(businessId, user.id)} initialEmployeeId={employeeId} currency={currency.code} minorUnit={currency.minor_unit} today={getBusinessTodayIso()} />
    </div>
  );
}

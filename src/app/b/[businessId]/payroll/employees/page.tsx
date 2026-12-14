import { requireModule } from "@/core/permissions/require-module";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { listEmployees } from "@/modules/payroll/services/payroll-service";
import { EmployeesClient } from "./employees-client";

export const metadata = {
  title: "Employees - Payroll",
};

export default async function EmployeesPage({
  params,
}: {
  params: Promise<{ businessId: string }>;
}) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "payroll");

  const employees = listEmployees(businessId, user.id);
  const columnSnapshots = decodeColumnSnapshots(listPreferences(businessId, user.id));

  return (
    <div className="page-container">
      <EmployeesClient
        businessId={businessId}
        employees={employees}
        currency={access.business.currency}
        serverSnapshot={columnSnapshots["payroll-employees"]}
      />
    </div>
  );
}

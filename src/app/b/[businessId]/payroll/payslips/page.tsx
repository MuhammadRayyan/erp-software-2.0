import { requireModule } from "@/core/permissions/require-module";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { listPayslips, listEmployees } from "@/modules/payroll/services/payroll-service";
import { PayslipsClient } from "./payslips-client";

export const metadata = {
  title: "Payslips - Payroll",
};

export default async function PayslipsPage({
  params,
}: {
  params: Promise<{ businessId: string }>;
}) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "payroll");

  const payslips = listPayslips(businessId, user.id);
  const employees = listEmployees(businessId, user.id);
  const columnSnapshots = decodeColumnSnapshots(listPreferences(businessId, user.id));

  return (
    <div className="page-container">
      <PayslipsClient
        businessId={businessId}
        payslips={payslips}
        employees={employees}
        currency={access.business.currency}
        serverSnapshot={columnSnapshots["payroll-payslips"]}
      />
    </div>
  );
}

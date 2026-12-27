import { PageHeader } from "@/components/page-header";
import { getBusinessDb } from "@/core/db/business";
import { requireModule } from "@/core/permissions/require-module";
import { PayslipItemManager } from "@/modules/payroll/components/payslip-item-manager";
import { listPayslipAccounts } from "@/modules/payroll/services/payroll-accounts";
import { listPayslipItems } from "@/modules/payroll/services/payslip-item-service";

export const metadata = { title: "Payslip items" };

export default async function PayslipItemsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "payroll");
  const items = listPayslipItems(businessId, user.id);
  return (
    <div className="page-container max-w-4xl">
      <PageHeader title="Payslip items" />
      <PayslipItemManager
        businessId={businessId}
        items={items}
        accounts={listPayslipAccounts(getBusinessDb(businessId, user.id).sqlite, { forItems: true })}
        defaultAccountId={items.find((item) => item.kind === "basic")?.accountId ?? ""}
      />
    </div>
  );
}

import { Breadcrumbs } from "@/components/breadcrumbs";
import { getBusinessDb } from "@/core/db/business";
import { requireModule } from "@/core/permissions/require-module";
import { PayslipItemManager } from "@/modules/payroll/components/payslip-item-manager";
import { listPayslipAccounts } from "@/modules/payroll/services/payroll-accounts";
import { listPayslipItems } from "@/modules/payroll/services/payslip-item-service";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";

export const metadata = { title: "Payslip items" };

export default async function PayslipItemsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "payroll");
  const items = listPayslipItems(businessId, user.id);
  const accounts = listPayslipAccounts(getBusinessDb(businessId, user.id).sqlite, { forItems: true });
  const suggested = (accountId?: string) => accounts.find((account) => account.id === accountId)?.id ?? "";
  return (
    <div className="page-container max-w-5xl">
      <Breadcrumbs businessId={businessId} items={[{ label: "Payslips", href: `/b/${businessId}/payroll/payslips` }, { label: "Payslip items" }]} />
      <PayslipItemManager
        businessId={businessId}
        items={items}
        accounts={accounts}
        suggestedAccounts={{
          earnings: suggested(items.find((item) => item.kind === "basic")?.accountId),
          deduction: suggested(items.find((item) => item.id === "item-other-deduction")?.accountId ?? "acct-payroll-deductions-4200"),
        }}
        serverSnapshot={decodeColumnSnapshots(listPreferences(businessId, user.id))["payroll-items"]}
      />
    </div>
  );
}

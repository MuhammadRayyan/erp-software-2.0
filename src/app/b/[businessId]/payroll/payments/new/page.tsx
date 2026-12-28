import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { validIsoDate } from "@/core/dates";
import { requireModule } from "@/core/permissions/require-module";
import { PAY_METHODS } from "@/modules/payroll/payroll-input";
import { SalaryPaymentForm } from "@/modules/payroll/components/salary-payment-form";
import { salaryPaymentFormData } from "@/modules/payroll/components/salary-payment-form-data";

export const metadata = { title: "New salary payment" };

export default async function NewSalaryPaymentPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ payslips?: string; month?: string; method?: string; date?: string; account?: string }> }) {
  const { businessId } = await params;
  const { payslips, month, method, date, account } = await searchParams;
  const { user } = await requireModule(businessId, "payroll");
  const { form } = salaryPaymentFormData(businessId, user.id, { payslipIds: payslips?.split(",").filter(Boolean), month, payMethod: PAY_METHODS.find((value) => value === method), date: validIsoDate(date), bankAccountId: account })!;
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Salary payments", href: `/b/${businessId}/payroll/payments` }, { label: "New salary payment" }]} />
      <PageHeader title="New salary payment" />
      <SalaryPaymentForm {...form} />
    </div>
  );
}

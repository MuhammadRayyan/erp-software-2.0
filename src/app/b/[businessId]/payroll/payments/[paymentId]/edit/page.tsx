import { notFound, redirect } from "next/navigation";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { BankMatchNote } from "@/modules/banking/bank-match-note";
import { SalaryPaymentForm } from "@/modules/payroll/components/salary-payment-form";
import { salaryPaymentFormData } from "@/modules/payroll/components/salary-payment-form-data";

export const metadata = { title: "Edit salary payment" };

export default async function EditSalaryPaymentPage({ params }: { params: Promise<{ businessId: string; paymentId: string }> }) {
  const { businessId, paymentId } = await params;
  const { user } = await requireModule(businessId, "payroll");
  const data = salaryPaymentFormData(businessId, user.id, { paymentId });
  if (!data) notFound();
  const listHref = `/b/${businessId}/payroll/payments`;
  if (data.payment!.status === "void") redirect(`${listHref}/${paymentId}`);
  const number = data.payment!.paymentNumber;
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Salary payments", href: listHref }, { label: number, href: `${listHref}/${paymentId}` }, { label: "Edit" }]} />
      <PageHeader title={`Edit ${number}`} />
      <BankMatchNote businessId={businessId} userId={user.id} type="salary_payment" id={paymentId} />
      <SalaryPaymentForm {...data.form} />
    </div>
  );
}

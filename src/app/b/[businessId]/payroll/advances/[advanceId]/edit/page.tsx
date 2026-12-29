import { notFound, redirect } from "next/navigation";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { BankMatchNote } from "@/modules/banking/bank-match-note";
import { AdvanceForm } from "@/modules/payroll/components/advance-form";
import { advanceFormData } from "@/modules/payroll/components/advance-form-data";

export const metadata = { title: "Edit advance" };

export default async function EditAdvancePage({ params }: { params: Promise<{ businessId: string; advanceId: string }> }) {
  const { businessId, advanceId } = await params;
  const { user } = await requireModule(businessId, "payroll");
  const data = advanceFormData(businessId, user.id, { advanceId });
  if (!data) notFound();
  const listHref = `/b/${businessId}/payroll/advances`;
  if (data.advance!.status === "void") redirect(`${listHref}/${advanceId}`);
  const number = data.advance!.advanceNumber;
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Advances", href: listHref }, { label: number, href: `${listHref}/${advanceId}` }, { label: "Edit" }]} />
      <PageHeader title={`Edit ${number}`} />
      <BankMatchNote businessId={businessId} userId={user.id} type="employee_advance" id={advanceId} />
      <AdvanceForm {...data.form} />
    </div>
  );
}

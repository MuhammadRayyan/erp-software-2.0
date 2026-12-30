import { EditLockNotice } from "@/components/documents/held-fields";
import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { requirePermission } from "@/core/permissions/require-module";
import { BankMatchNote } from "@/modules/banking/bank-match-note";
import { SupplierPaymentForm } from "@/modules/supplier-payments/supplier-payment-form";
import { getSupplierPaymentFormData, supplierPaymentToInput } from "@/modules/supplier-payments/supplier-payment-form-data";
import { getSupplierPayment } from "@/modules/supplier-payments/supplier-payment-service";

export default async function EditPaymentPage({ params }: { params: Promise<{ businessId: string; paymentId: string }> }) {
  const { businessId, paymentId } = await params;
  const { user, access } = await requirePermission(businessId, "purchases", "edit");
  const record = getSupplierPayment(businessId, user.id, paymentId);
  if (!record || !["draft", "posted"].includes(record.payment.document_status)) notFound();
  const { minorUnitOf, ...form } = getSupplierPaymentFormData(businessId, user.id, access.business.currency, record);
  const number = record.payment.payment_number;
  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Payments", href: `/b/${businessId}/purchases/payments` },
          { label: number, href: `/b/${businessId}/purchases/payments/${paymentId}` },
          { label: "Edit" },
        ]}
      />
      <PageHeader title={`Edit payment ${number}`} />
      <BankMatchNote businessId={businessId} userId={user.id} type="supplier_payment" id={paymentId} />
      <EditLockNotice lock={form.editing?.lock} />
      <SupplierPaymentForm
        businessId={businessId}
        {...form}
        initial={supplierPaymentToInput(record, minorUnitOf(record.payment.currency_code), minorUnitOf(access.business.currency))}
      />
    </div>
  );
}

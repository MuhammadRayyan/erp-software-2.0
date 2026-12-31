import { receiptName } from "@/modules/documents/record-names";
import { EditLockNotice } from "@/components/documents/held-fields";
import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { requirePermission } from "@/core/permissions/require-module";
import { BankMatchNote } from "@/modules/banking/bank-match-note";
import { ReceiptForm } from "@/modules/receipts/receipt-form";
import { getReceiptFormData, receiptToInput } from "@/modules/receipts/receipt-form-data";
import { getReceipt } from "@/modules/receipts/receipt-service";

export default async function EditReceiptPage({ params }: { params: Promise<{ businessId: string; receiptId: string }> }) {
  const { businessId, receiptId } = await params;
  const { user, access } = await requirePermission(businessId, "sales", "edit");
  const record = getReceipt(businessId, user.id, receiptId);
  if (!record || !["draft", "posted"].includes(record.receipt.document_status)) notFound();
  const { minorUnitOf, ...form } = getReceiptFormData(businessId, user.id, access.business.currency, record);
  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Receipts", href: `/b/${businessId}/sales/receipts` },
          { label: receiptName(String(record.receipt.customer_name)), href: `/b/${businessId}/sales/receipts/${receiptId}` },
          { label: "Edit" },
        ]}
      />
      <PageHeader title="Edit receipt" />
      <BankMatchNote businessId={businessId} userId={user.id} type="receipt" id={receiptId} />
      <EditLockNotice lock={form.editing?.lock} />
      <ReceiptForm
        businessId={businessId}
        {...form}
        initial={receiptToInput(record, minorUnitOf(record.receipt.currency_code), minorUnitOf(access.business.currency))}
      />
    </div>
  );
}

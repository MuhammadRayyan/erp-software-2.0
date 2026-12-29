import { recordVersion } from "@/modules/shared/record-version";
import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import Link from "@/components/ui/link";
import { requireModule } from "@/core/permissions/require-module";
import { getDeliveryNote, deliveryNoteToInput } from "@/modules/inventory/delivery-note-service";
import { StockDocumentForm } from "@/modules/inventory/stock-document-form";
import { getStockDocumentFormOptions } from "@/modules/inventory/stock-document-form-data";

export default async function EditDeliveryNotePage({ params }: { params: Promise<{ businessId: string; deliveryId: string }> }) {
  const { businessId, deliveryId } = await params;
  const { user } = await requireModule(businessId, "delivery-notes");
  const record = getDeliveryNote(businessId, user.id, deliveryId);
  if (!record || record.delivery.document_status === "void") notFound();
  if (record.editLock) {
    return <div className="page-container"><PageHeader title="Locked delivery note" description={record.editLock} /><Button asChild><Link href={`/b/${businessId}/sales/delivery-notes/${deliveryId}`}>Return to delivery note</Link></Button></div>;
  }
  const initial = { ...deliveryNoteToInput(record), version: recordVersion(businessId, user.id, "delivery_notes", deliveryId) };
  const number = String(record.delivery.delivery_number);
  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Delivery notes", href: `/b/${businessId}/sales/delivery-notes` },
          { label: number, href: `/b/${businessId}/sales/delivery-notes/${deliveryId}` },
          { label: "Edit" },
        ]}
      />
      <PageHeader title="Edit delivery note" />
      <StockDocumentForm
        kind="delivery-note"
        businessId={businessId}
        documentId={deliveryId}
        status={record.delivery.document_status as "draft" | "posted"}
        {...getStockDocumentFormOptions("delivery-note", businessId, user.id, { quoteId: initial.salesQuoteId, orderId: initial.salesOrderId, invoiceId: initial.salesInvoiceId }, deliveryId, { ...initial, party: { id: initial.customerId, name: String(record.delivery.customer_name) } })}
        initial={initial}
      />
    </div>
  );
}

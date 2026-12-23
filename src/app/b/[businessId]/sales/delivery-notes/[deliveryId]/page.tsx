import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { DocumentJournalEntries } from "@/modules/accounting/components/document-journal-entries";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { getDeliveryNote } from "@/modules/inventory/delivery-note-service";
import { DeliveryNoteViewActions } from "@/modules/inventory/delivery-note-view-actions";
import type { InventoryDocumentStatus } from "@/modules/inventory/inventory-document";
import { StockDocumentView } from "@/modules/inventory/stock-document-view";

export default async function DeliveryNotePage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string; deliveryId: string }>;
  searchParams: Promise<{ notice?: string }>;
}) {
  const { businessId, deliveryId } = await params;
  const { notice } = await searchParams;
  const { user, access } = await requireModule(businessId, "delivery-notes");
  const record = getDeliveryNote(businessId, user.id, deliveryId);
  if (!record) notFound();
  const document = record.delivery;
  const number = String(document.delivery_number);
  const status = String(document.document_status) as InventoryDocumentStatus;

  return (
    <StockDocumentView
      businessId={businessId}
      list={{ label: "Delivery notes", path: "sales/delivery-notes" }}
      label="Delivery note"
      number={number}
      status={status}
      date={String(document.date)}
      location={document.updates_stock && document.location_code ? `${document.location_code} ${document.location_name}` : null}
      party={{ name: String(document.customer_name), href: `/b/${businessId}/customers/${document.customer_id}` }}
      linked={[
        { key: "quote", label: "Sales quote", id: document.sales_quote_id, number: document.quote_number, path: "sales/quotes" },
        { key: "order", label: "Sales order", id: document.sales_order_id, number: document.order_number, path: "sales/orders" },
        { key: "invoice", label: "Sales invoice", id: document.sales_invoice_id, number: document.invoice_number, path: "sales/invoices" },
      ]}
      notice={notice}
      actions={<DeliveryNoteViewActions businessId={businessId} deliveryId={deliveryId} number={number} status={status} />}
      view={getDocumentViewData(businessId, user.id, access.business.name, access.business.currency, "delivery-note", deliveryId)}
      attachments={attachmentsTab(businessId, user.id, access, "delivery_note", deliveryId)}
      journal={<DocumentJournalEntries businessId={businessId} userId={user.id} currency={access.business.currency} sources={[{ type: "delivery_note", id: deliveryId }]} />}
    />
  );
}

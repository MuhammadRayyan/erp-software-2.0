import { DocumentHistory } from "@/modules/history/components/document-history";
import { notFound } from "next/navigation";
import { getBusinessDb } from "@/core/db/business";
import { requireModule } from "@/core/permissions/require-module";
import { DocumentJournalEntries } from "@/modules/accounting/components/document-journal-entries";
import { getCustomer } from "@/modules/customers/customer-service";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import { cancelledInvoiceOf } from "@/modules/documents/engine/invoice-deliveries";
import { SALES_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { getDeliveryNote } from "@/modules/inventory/delivery-note-service";
import { StockDocumentViewActions } from "@/modules/inventory/stock-document-actions-ui";
import { buildDocumentEmailContext, buildDocumentEmailDefaults } from "@/modules/email/email-defaults";
import type { InventoryDocumentStatus } from "@/modules/inventory/inventory-document";
import { StockDocumentView } from "@/modules/inventory/stock-document-view";

export default async function DeliveryNotePage({ params }: {
  params: Promise<{ businessId: string; deliveryId: string }>;
}) {
  const { businessId, deliveryId } = await params;
  const { user, access } = await requireModule(businessId, "delivery-notes");
  const record = getDeliveryNote(businessId, user.id, deliveryId);
  if (!record) notFound();
  const document = record.delivery;
  const number = String(document.delivery_number);
  const status = String(document.document_status) as InventoryDocumentStatus;

  const view = getDocumentViewData(businessId, user.id, access.business.name, access.business.currency, "delivery-note", deliveryId);
  const to = getCustomer(businessId, user.id, String(document.customer_id))?.email ?? "";
  // A void note is not sent to the customer.
  const emailDefaults = status === "void" ? null : buildDocumentEmailDefaults(
    buildDocumentEmailContext(access.business.name, "Delivery note", {
      currencyCode: view.currency,
      documentNumber: number,
      documentDate: String(document.date),
      dueDate: "-",
      partyName: String(document.customer_name),
      totalMinor: view.totalMinor,
    }, to),
    to,
    { businessId, userId: user.id, templateType: "delivery-note" },
  );

  return (
    <StockDocumentView
      businessId={businessId}
      userId={user.id}
      kind="delivery-note"
      id={deliveryId}
      list={{ label: "Delivery notes", path: "sales/delivery-notes" }}
      label="Delivery note"
      number={number}
      status={status}
      date={String(document.date)}
      location={(status === "posted" ? record.movedStock : document.updates_stock) && document.location_code ? `${document.location_code} ${document.location_name}` : null}
      party={{ name: String(document.customer_name), href: `/b/${businessId}/customers/${document.customer_id}` }}
      linked={[
        { key: "quote", label: "Sales quote", id: document.sales_quote_id, number: document.quote_number, path: "sales/quotes" },
        { key: "order", label: "Sales order", id: document.sales_order_id, number: document.order_number, path: "sales/orders" },
        { key: "invoice", label: "Sales invoice", id: document.sales_invoice_id, number: document.invoice_number, path: "sales/invoices" },
      ]}
      cancelledInvoice={cancelledInvoiceOf(getBusinessDb(businessId, user.id).sqlite, SALES_FULFILMENT, deliveryId)}
      actions={<StockDocumentViewActions kind="delivery-note" businessId={businessId} documentId={deliveryId} number={number} status={status} movedStock={record.movedStock} canBeInvoiced={Boolean(document.can_be_invoiced)} emailDefaults={emailDefaults} />}
      view={view}
      attachments={attachmentsTab(businessId, user.id, access, "delivery_note", deliveryId)}
      journal={<><DocumentJournalEntries businessId={businessId} userId={user.id} sources={[{ type: "delivery_note", id: deliveryId }]} /><DocumentHistory businessId={businessId} userId={user.id} type="delivery_note" id={deliveryId} /></>}
    />
  );
}

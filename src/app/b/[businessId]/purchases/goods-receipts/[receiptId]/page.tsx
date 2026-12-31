import { supplierPaperName } from "@/modules/documents/record-names";
import { DocumentHistory } from "@/modules/history/components/document-history";
import { notFound } from "next/navigation";
import { getBusinessDb } from "@/core/db/business";
import { requireModule } from "@/core/permissions/require-module";
import { DocumentJournalEntries } from "@/modules/accounting/components/document-journal-entries";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import { cancelledInvoiceOf } from "@/modules/documents/engine/invoice-deliveries";
import { PURCHASE_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { notStockedNotice } from "@/modules/inventory/billed-goods";
import { getGoodsReceipt } from "@/modules/inventory/goods-receipt-service";
import { StockDocumentViewActions } from "@/modules/inventory/stock-document-actions-ui";
import type { InventoryDocumentStatus } from "@/modules/inventory/inventory-document";
import { StockDocumentView } from "@/modules/inventory/stock-document-view";

export default async function GoodsReceiptPage({ params }: {
  params: Promise<{ businessId: string; receiptId: string }>;
}) {
  const { businessId, receiptId } = await params;
  const { user, access } = await requireModule(businessId, "goods-receipts");
  const record = getGoodsReceipt(businessId, user.id, receiptId);
  if (!record) notFound();
  const { sqlite } = getBusinessDb(businessId, user.id);
  const document = record.receipt;
  const number = supplierPaperName({ reference: document.reference as string | null, number: String(document.receipt_number) });
  const status = String(document.document_status) as InventoryDocumentStatus;

  return (
    <StockDocumentView
      businessId={businessId}
      userId={user.id}
      kind="goods-receipt"
      id={receiptId}
      list={{ label: "Goods receipts", path: "purchases/goods-receipts" }}
      label="Goods receipt"
      number={number}
      status={status}
      date={String(document.date)}
      location={(status === "posted" ? record.movedStock : document.updates_stock) && document.location_code ? `${document.location_code} ${document.location_name}` : null}
      party={{ name: String(document.supplier_name), href: `/b/${businessId}/suppliers/${document.supplier_id}` }}
      linked={[
        { key: "quote", label: "Purchase quote", id: document.purchase_quote_id, number: document.quote_name, path: "purchases/quotes" },
        { key: "order", label: "Purchase order", id: document.purchase_order_id, number: document.order_number, path: "purchases/orders" },
        { key: "invoice", label: "Purchase invoice", id: document.purchase_invoice_id, number: document.invoice_name, path: "purchases/invoices" },
      ]}
      cancelledInvoice={cancelledInvoiceOf(sqlite, PURCHASE_FULFILMENT, receiptId)}
      notice={notStockedNotice(sqlite, receiptId)}
      actions={<StockDocumentViewActions kind="goods-receipt" businessId={businessId} documentId={receiptId} number={number} status={status} movedStock={record.movedStock} canBeInvoiced={Boolean(document.can_be_invoiced)} />}
      view={getDocumentViewData(businessId, user.id, access.business.name, access.business.currency, "goods-receipt", receiptId)}
      attachments={attachmentsTab(businessId, user.id, access, "goods_receipt", receiptId)}
      journal={<><DocumentJournalEntries businessId={businessId} userId={user.id} sources={[{ type: "goods_receipt", id: receiptId }]} /><DocumentHistory businessId={businessId} userId={user.id} type="goods_receipt" id={receiptId} /></>}
    />
  );
}

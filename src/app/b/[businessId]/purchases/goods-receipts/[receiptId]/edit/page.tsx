import { supplierPaperName } from "@/modules/documents/record-names";
import { TOLD_NOTHING } from "@/modules/documents/engine/job-documents";
import { recordVersion } from "@/modules/shared/record-version";
import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { EditLockNotice } from "@/components/documents/held-fields";
import { requireModule } from "@/core/permissions/require-module";
import { maySeeCosts, withoutCosts } from "@/modules/inventory/item-costs";
import { getGoodsReceipt, goodsReceiptToInput } from "@/modules/inventory/goods-receipt-service";
import { StockDocumentForm } from "@/modules/inventory/stock-document-form";
import { getStockDocumentFormOptions } from "@/modules/inventory/stock-document-form-data";

export default async function EditGoodsReceiptPage({ params }: { params: Promise<{ businessId: string; receiptId: string }> }) {
  const { businessId, receiptId } = await params;
  const { user } = await requireModule(businessId, "goods-receipts");
  const record = getGoodsReceipt(businessId, user.id, receiptId);
  if (!record || record.receipt.document_status === "void") notFound();
  const initial = { ...(maySeeCosts(businessId, user.id) ? goodsReceiptToInput(record) : withoutCosts(goodsReceiptToInput(record))), version: recordVersion(businessId, user.id, "goods_receipts", receiptId), known: TOLD_NOTHING };
  const number = supplierPaperName({ reference: record.receipt.reference as string | null, number: String(record.receipt.receipt_number) });
  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Goods receipts", href: `/b/${businessId}/purchases/goods-receipts` },
          { label: number, href: `/b/${businessId}/purchases/goods-receipts/${receiptId}` },
          { label: "Edit" },
        ]}
      />
      <PageHeader title="Edit goods receipt" />
      <EditLockNotice lock={record.editLock} />
      <StockDocumentForm
        held={record.editLock?.held}
        kind="goods-receipt"
        businessId={businessId}
        documentId={receiptId}
        status={record.receipt.document_status as "draft" | "posted"}
        {...getStockDocumentFormOptions("goods-receipt", businessId, user.id, { quoteId: initial.purchaseQuoteId, orderId: initial.purchaseOrderId, invoiceId: initial.purchaseInvoiceId }, receiptId, initial)}
        initial={initial}
      />
    </div>
  );
}

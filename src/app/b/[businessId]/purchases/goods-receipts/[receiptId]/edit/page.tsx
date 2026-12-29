import { recordVersion } from "@/modules/shared/record-version";
import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import Link from "@/components/ui/link";
import { requireModule } from "@/core/permissions/require-module";
import { getGoodsReceipt, goodsReceiptToInput } from "@/modules/inventory/goods-receipt-service";
import { StockDocumentForm } from "@/modules/inventory/stock-document-form";
import { getStockDocumentFormOptions } from "@/modules/inventory/stock-document-form-data";

export default async function EditGoodsReceiptPage({ params }: { params: Promise<{ businessId: string; receiptId: string }> }) {
  const { businessId, receiptId } = await params;
  const { user } = await requireModule(businessId, "goods-receipts");
  const record = getGoodsReceipt(businessId, user.id, receiptId);
  if (!record || record.receipt.document_status === "void") notFound();
  if (record.editLock) {
    return <div className="page-container"><PageHeader title="Locked goods receipt" description={record.editLock} /><Button asChild><Link href={`/b/${businessId}/purchases/goods-receipts/${receiptId}`}>Return to goods receipt</Link></Button></div>;
  }
  const initial = { ...goodsReceiptToInput(record), version: recordVersion(businessId, user.id, "goods_receipts", receiptId) };
  const number = String(record.receipt.receipt_number);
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
      <StockDocumentForm
        kind="goods-receipt"
        businessId={businessId}
        documentId={receiptId}
        status={record.receipt.document_status as "draft" | "posted"}
        {...getStockDocumentFormOptions("goods-receipt", businessId, user.id, { quoteId: initial.purchaseQuoteId, orderId: initial.purchaseOrderId, invoiceId: initial.purchaseInvoiceId }, receiptId, { ...initial, party: { id: initial.supplierId, name: String(record.receipt.supplier_name) } })}
        initial={initial}
      />
    </div>
  );
}

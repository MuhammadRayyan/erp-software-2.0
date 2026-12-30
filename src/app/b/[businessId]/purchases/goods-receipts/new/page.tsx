import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { withMade } from "@/lib/way-back";
import { requireModule } from "@/core/permissions/require-module";
import { StockDocumentForm } from "@/modules/inventory/stock-document-form";
import { getStockDocumentFormOptions, newGoodsReceiptInput } from "@/modules/inventory/stock-document-form-data";

export default async function NewGoodsReceiptPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ made?: string; supplierId?: string; quoteId?: string; orderId?: string; invoiceId?: string; itemId?: string }>;
}) {
  const { businessId } = await params;
  const { quoteId, orderId, invoiceId, itemId, supplierId } = withMade(await searchParams);
  const { user } = await requireModule(businessId, "goods-receipts");
  const initial = newGoodsReceiptInput(businessId, user.id, { quoteId, orderId, invoiceId, itemId, partyId: supplierId });
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Goods receipts", href: `/b/${businessId}/purchases/goods-receipts` }, { label: "New goods receipt" }]} />
      <PageHeader title="New goods receipt" />
      <StockDocumentForm
        key={[quoteId, orderId, invoiceId].join("|")}
        kind="goods-receipt"
        businessId={businessId}
        {...getStockDocumentFormOptions("goods-receipt", businessId, user.id, { quoteId, orderId, invoiceId }, undefined, initial)}
        initial={initial}
      />
    </div>
  );
}

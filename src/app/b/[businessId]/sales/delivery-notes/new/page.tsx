import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { StockDocumentForm } from "@/modules/inventory/stock-document-form";
import { getStockDocumentFormOptions, newDeliveryNoteInput } from "@/modules/inventory/stock-document-form-data";

export default async function NewDeliveryNotePage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ quoteId?: string; orderId?: string; invoiceId?: string; itemId?: string }>;
}) {
  const { businessId } = await params;
  const { quoteId, orderId, invoiceId, itemId } = await searchParams;
  const { user } = await requireModule(businessId, "delivery-notes");
  const initial = newDeliveryNoteInput(businessId, user.id, { quoteId, orderId, invoiceId, itemId });
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Delivery notes", href: `/b/${businessId}/sales/delivery-notes` }, { label: "New delivery note" }]} />
      <PageHeader title="New delivery note" />
      <StockDocumentForm
        kind="delivery-note"
        businessId={businessId}
        isPrefilled={Boolean(quoteId || orderId || invoiceId || itemId)}
        {...getStockDocumentFormOptions("delivery-note", businessId, user.id, { quoteId, orderId, invoiceId }, undefined, initial)}
        initial={initial}
      />
    </div>
  );
}

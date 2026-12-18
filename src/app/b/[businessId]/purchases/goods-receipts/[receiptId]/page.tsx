import { PageHeader } from "@/components/page-header";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { NoticeToast } from "@/components/notice-toast";
import { StatusBadge } from "@/components/status-badge";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate, formatMoney } from "@/core/format";
import type { InventoryDocumentStatus } from "@/modules/inventory/inventory-document";
import { getGoodsReceipt } from "@/modules/inventory/goods-receipt-service";
import { GoodsReceiptViewActions } from "@/modules/inventory/goods-receipt-view-actions";
import { Breadcrumbs } from "@/components/breadcrumbs";
import type { FlowStep } from "@/components/documents/document-flow-stepper";
import { DocumentDetails } from "@/components/documents/document-details";
import { DetailsLinks, type DetailsLink } from "@/components/documents/document-details-sections";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";

export default async function GoodsReceiptViewPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string; receiptId: string }>;
  searchParams: Promise<{ notice?: string }>;
}) {
  const { businessId, receiptId } = await params;
  const { notice } = await searchParams;
  const { user, access } = await requireModule(businessId, "inventory");
  const record = getGoodsReceipt(businessId, user.id, receiptId);
  if (!record) notFound();
  const r = record.receipt;
  const status = String(r.document_status) as InventoryDocumentStatus;
  const total = record.lines.reduce((sum, line) => sum + Number(line.value_minor), 0);

  const flowSteps: FlowStep[] = [
    ...(r.purchase_order_id
      ? [{
          key: "order",
          label: "Purchase order",
          documentNumber: String(r.order_number),
          href: `/b/${businessId}/purchases/orders/${String(r.purchase_order_id)}`,
          state: "completed" as const,
        }]
      : []),
    {
      key: "goods-receipt",
      label: "Goods receipt",
      documentNumber: String(r.receipt_number),
      statusLabel: status,
      state: "current",
    },
    ...(r.purchase_invoice_id
      ? [{
          key: "invoice",
          label: "Purchase invoice",
          documentNumber: String(r.internal_number),
          href: `/b/${businessId}/purchases/invoices/${String(r.purchase_invoice_id)}`,
          state: "completed" as const,
        }]
      : []),
  ];
  const links: DetailsLink[] = [
    ...(r.purchase_order_id ? [{ key: "order", label: "Purchase order", number: String(r.order_number), href: `/b/${businessId}/purchases/orders/${String(r.purchase_order_id)}` }] : []),
    ...(r.purchase_invoice_id ? [{ key: "invoice", label: "Purchase invoice", number: String(r.internal_number), href: `/b/${businessId}/purchases/invoices/${String(r.purchase_invoice_id)}` }] : []),
  ];

  const viewBundle = getDocumentViewData(
    businessId,
    user.id,
    access.business.name,
    access.business.currency,
    "goods-receipt",
    receiptId
  );

  return (
    <div className="page-container">
      <NoticeToast message={notice} />
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Goods receipts", href: `/b/${businessId}/purchases/goods-receipts` },
          { label: String(r.receipt_number) },
        ]}
      />
      <PageHeader
        stacked
        title={String(r.receipt_number)}
        titleClassName="tabular"
        badges={<>
          <StatusBadge status={status} />
        </>}
        meta={<>
          <p className="mt-2 font-medium">
            {(r as any).supplier_id ? (
              <Link href={`/b/${businessId}/suppliers/${String((r as any).supplier_id)}`} className="hover:text-primary hover:underline transition-colors">
                {String(r.supplier_name)}
              </Link>
            ) : (
              String(r.supplier_name)
            )}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            {formatDate(String(r.date))} · {String(r.location_code)} {String(r.location_name)}
          </p>
          <p className="money mt-3 text-xl font-semibold">
            {formatMoney(total, access.business.currency)}
          </p>
        </>}
      >
        <GoodsReceiptViewActions
          businessId={businessId}
          receiptId={receiptId}
          number={String(r.receipt_number)}
          status={status}
        />
      </PageHeader>

      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={String(r.receipt_number)}
        extraTabs={attachmentsTab(businessId, user.id, access, "goods_receipt", receiptId)}
      >
        <DocumentDetails flow={flowSteps}>
          <DetailsLinks title="Linked documents" links={links} />
        </DocumentDetails>
      </DocumentViewLayout>
    </div>
  );
}

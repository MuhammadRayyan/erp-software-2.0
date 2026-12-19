import { PageHeader } from "@/components/page-header";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { NoticeToast } from "@/components/notice-toast";
import { StatusBadge } from "@/components/status-badge";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate, formatMoney } from "@/core/format";
import type { InventoryDocumentStatus } from "@/modules/inventory/inventory-document";
import { getDeliveryNote } from "@/modules/inventory/delivery-note-service";
import { DeliveryNoteViewActions } from "@/modules/inventory/delivery-note-view-actions";
import { Breadcrumbs } from "@/components/breadcrumbs";
import type { FlowStep } from "@/components/documents/document-flow-stepper";
import { DocumentDetails } from "@/components/documents/document-details";
import { DetailsLinks, type DetailsLink } from "@/components/documents/document-details-sections";
import { hasActionPermission } from "@/core/permissions/permissions";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";

export default async function DeliveryNoteViewPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string; deliveryId: string }>;
  searchParams: Promise<{ notice?: string }>;
}) {
  const { businessId, deliveryId } = await params;
  const { notice } = await searchParams;
  const { user, access } = await requireModule(businessId, "inventory");
  const record = getDeliveryNote(businessId, user.id, deliveryId);
  if (!record) notFound();
  const d = record.delivery;
  const status = String(d.document_status) as InventoryDocumentStatus;
  const total = record.lines.reduce((sum, line) => sum + Number(line.value_minor), 0);
  const canViewAccounting = hasActionPermission(businessId, user.id, "accounting", "view");
  const journal = canViewAccounting ? record.journal : null;

  const flowSteps: FlowStep[] = [
    ...(d.sales_invoice_id
      ? [{
          key: "invoice",
          label: "Sales invoice",
          documentNumber: String(d.invoice_number),
          href: `/b/${businessId}/sales/invoices/${String(d.sales_invoice_id)}`,
          state: "completed" as const,
        }]
      : []),
    {
      key: "delivery",
      label: "Delivery note",
      documentNumber: String(d.delivery_number),
      statusLabel: status,
      state: "current" as const,
    },
    ...(journal
      ? [{
          key: "journal",
          label: "Journal",
          documentNumber: journal.entry_number,
          href: `/b/${businessId}/accounting/journal/${journal.id}`,
          state: "completed" as const,
        }]
      : canViewAccounting && status !== "void"
        ? [{ key: "journal", label: "Journal", state: "pending" as const }]
        : []),
  ];
  const links: DetailsLink[] = [
    ...(d.sales_order_id ? [{ key: "order", label: "Sales order", number: String(d.order_number), href: `/b/${businessId}/sales/orders/${String(d.sales_order_id)}` }] : []),
    ...(d.sales_invoice_id ? [{ key: "invoice", label: "Sales invoice", number: String(d.invoice_number), href: `/b/${businessId}/sales/invoices/${String(d.sales_invoice_id)}` }] : []),
    ...(journal ? [{ key: "journal", label: "Journal", number: journal.entry_number, href: `/b/${businessId}/accounting/journal/${journal.id}` }] : []),
  ];

  const viewBundle = getDocumentViewData(
    businessId,
    user.id,
    access.business.name,
    access.business.currency,
    "delivery-note",
    deliveryId
  );

  return (
    <div className="page-container">
      <NoticeToast message={notice} />
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Delivery notes", href: `/b/${businessId}/sales/delivery-notes` },
          { label: String(d.delivery_number) },
        ]}
      />
      <PageHeader
        stacked
        title={String(d.delivery_number)}
        titleClassName="tabular"
        badges={<>
          <StatusBadge status={status} />
        </>}
        meta={<>
          <p className="mt-2 font-medium">
            {(d as any).customer_id ? (
              <Link href={`/b/${businessId}/customers/${String((d as any).customer_id)}`} className="hover:text-primary hover:underline transition-colors">
                {String(d.customer_name)}
              </Link>
            ) : (
              String(d.customer_name)
            )}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            {formatDate(String(d.date))} · {String(d.location_code)} {String(d.location_name)}
          </p>
          <p className="money mt-3 text-xl font-semibold">
            Cost of sales {formatMoney(total, access.business.currency)}
          </p>
        </>}
      >
        <DeliveryNoteViewActions
          businessId={businessId}
          deliveryId={deliveryId}
          number={String(d.delivery_number)}
          status={status}
          journalId={record.journal?.id ?? null}
        />
      </PageHeader>

      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={String(d.delivery_number)}
        extraTabs={attachmentsTab(businessId, user.id, access, "delivery_note", deliveryId)}
      >
        <DocumentDetails flow={flowSteps}>
          <DetailsLinks title="Linked documents" links={links} />
        </DocumentDetails>
      </DocumentViewLayout>
    </div>
  );
}

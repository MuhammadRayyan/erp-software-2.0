import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { ArrowLeft } from "lucide-react";
import { requireModule } from "@/core/permissions/require-module";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { listCustomers } from "@/modules/customers/customer-service";
import { DeliveryNoteForm } from "@/modules/inventory/delivery-note-form";
import { getDeliverySourceLines } from "@/modules/inventory/delivery-note-service";
import { listInventoryItemOptions } from "@/modules/inventory/inventory-item-service";
import { getDefaultInventoryLocation, listInventoryLocations } from "@/modules/inventory/inventory-location-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { listInvoices } from "@/modules/sales-invoices/invoice-service";
import { getSalesOrder } from "@/modules/sales-orders/sales-order-service";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { getBusinessTodayIso } from "@/core/format";
import { getBusinessDb } from "@/core/db/business";

export default async function NewDeliveryNotePage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ invoiceId?: string; orderId?: string; itemId?: string }>;
}) {
  const { businessId } = await params;
  const query = await searchParams;
  const { user } = await requireModule(businessId, "inventory");
  const formDefaults = getFormDefaults(businessId, user.id, "delivery-note");

  const items = listInventoryItemOptions(businessId, user.id);
  const locations = listInventoryLocations(businessId, user.id, true);
  const defaultLocation = getDefaultInventoryLocation(businessId, user.id);
  const customers = listCustomers(businessId, user.id);
  const invoices = listInvoices(businessId, user.id, { status: "document:posted" }).filter((row) => row.documentStatus === "posted");
  const projects = listProjectOptions(businessId, user.id);

  const sourceRows = query.invoiceId ? getDeliverySourceLines(businessId, user.id, query.invoiceId) : [];
  const firstSource = sourceRows[0];
  const sourceInvoiceLines = sourceRows
    .filter((row) => Number(row.quantity_micros) > Number(row.completed_micros))
    .map((row) => ({
      itemId: String(row.item_id),
      description: String(row.description),
      quantity: quantityMicrosToInput(Number(row.quantity_micros) - Number(row.completed_micros)),
      projectId: String(row.project_id ?? ""),
      salesInvoiceLineId: String(row.source_line_id),
    }));

  const sourceOrder = query.orderId ? getSalesOrder(businessId, user.id, query.orderId) : null;
  const sourceOrderLines = sourceOrder
    ? sourceOrder.lines
        .filter((l) => Boolean(l.itemId) && l.remainingMicros > 0)
        .map((line) => ({
          itemId: String(line.itemId),
          description: line.description,
          quantity: quantityMicrosToInput(line.remainingMicros),
          projectId: String(line.projectId ?? ""),
          salesInvoiceLineId: "",
        }))
    : [];

  const directItem = items.find((i) => i.id === query.itemId);
  const lines = sourceInvoiceLines.length
    ? sourceInvoiceLines
    : sourceOrderLines.length
    ? sourceOrderLines
    : [
        {
          itemId: directItem?.id ?? "",
          description: directItem?.name ?? "",
          quantity: "1",
          projectId: "",
          salesInvoiceLineId: "",
        },
      ];

  const sourceInvoice = invoices.find((invoice) => invoice.id === query.invoiceId);
  const customerId = String(
    firstSource?.customer_id ?? sourceInvoice?.customerId ?? sourceOrder?.order.customerId ?? ""
  );
  const projectId = String(
    firstSource?.header_project_id ?? sourceOrder?.order.projectId ?? ""
  );
  // The customer's PO number (the invoice or order itself is linked, not copied here).
  const reference = query.invoiceId
    ? ((getBusinessDb(businessId, user.id).sqlite.prepare("SELECT reference FROM sales_invoices WHERE id = ?").get(query.invoiceId) as { reference: string | null } | undefined)?.reference ?? "")
    : sourceOrder?.order.reference ?? "";

  const backHref = query.invoiceId
    ? `/b/${businessId}/sales/invoices/${query.invoiceId}`
    : query.orderId
    ? `/b/${businessId}/sales/orders/${query.orderId}`
    : `/b/${businessId}/sales/delivery-notes`;

  return (
    <div className="page-container">
      <Link
        href={backHref}
        className="mb-5 inline-flex items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Back
      </Link>
      <PageHeader title="New delivery note" />
      <DeliveryNoteForm
        businessId={businessId}
        customers={customers.map(({ id, name }) => ({ id, name }))}
        locations={locations.map((row) => ({ id: row.id, code: row.code, name: row.name }))}
        items={items.map(({ id, sku, name, unitName }) => ({ id, sku, name, unitName }))}
        invoices={invoices.map((row) => ({ id: row.id, number: row.invoiceNumber, customerId: row.customerId }))}
        projects={projects.map((p) => ({ id: p.id, code: p.code, name: p.name, customerId: p.customer_id }))}
        initial={{
          customerId,
          salesInvoiceId: query.invoiceId ?? "",
          salesOrderId: !query.invoiceId && sourceOrder ? sourceOrder.order.id : "",
          date: getBusinessTodayIso(),
          locationId: defaultLocation?.id ?? "",
          reference,
          projectId,
          notes: formDefaults.defaultNotes ?? "",
          lines,
        }}
      />
    </div>
  );
}

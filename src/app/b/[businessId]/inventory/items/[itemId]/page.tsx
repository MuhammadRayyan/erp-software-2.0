import { shownNumber } from "@/lib/document-name";
import { DetourLink } from "@/components/detour-link";
import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { StatusBadge } from "@/components/status-badge";
import { ArrowDownToLine, ArrowUpFromLine, Pencil, SlidersHorizontal } from "lucide-react";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate, formatMoney } from "@/core/format";
import { getInventoryItem } from "@/modules/inventory/inventory-item-service";
import { formatQuantityMicros, formatUnitCostMicros, movementTypeLabel, STOCK_TRANSFER_SOURCE } from "@/modules/inventory/inventory-format";
import { DeleteStockTransferButton, StockAtLocationActions, TransferStockButton } from "@/modules/inventory/stock-transfer-controls";
import { Breadcrumbs } from "@/components/breadcrumbs";

const SECTION = "mt-7 border-t border-border pt-5";

/** The orders or invoices an item is on; what came or went only for goods in stock. */
function DocumentsTable({ businessId, path, headings, rows, inStock }: {
  businessId: string;
  path: string;
  headings: { document: string; party: string; quantity: string; done: string };
  rows: { lineId: string; id: string; number: string; party: string; status: string; quantityMicros: number; doneMicros: number; /** Issued or posted: a draft or void one waits for nothing. */ counts: boolean }[];
  inStock: boolean;
}) {
  return (
    <div className="mt-3 overflow-x-auto rounded-md border border-border">
      <table className="data-table min-w-table-lg">
        <thead>
          <tr>
            <th>{headings.document}</th>
            <th>{headings.party}</th>
            <th>Status</th>
            <th className="text-right!">{inStock ? headings.quantity : "Quantity"}</th>
            {inStock && <th className="text-right!">{headings.done}</th>}
            {inStock && <th className="text-right!">Remaining</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.lineId}>
              <td><Link href={`/b/${businessId}/${path}/${row.id}`} className="tabular font-medium text-primary hover:underline">{shownNumber(row.number)}</Link></td>
              <td>{row.party}</td>
              <td><StatusBadge status={row.status} /></td>
              <td className="money text-right">{formatQuantityMicros(row.quantityMicros)}</td>
              {inStock && <td className="money text-right">{formatQuantityMicros(row.doneMicros)}</td>}
              {inStock && <td className="money text-right">{row.counts ? formatQuantityMicros(Math.max(0, row.quantityMicros - row.doneMicros)) : "—"}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function InventoryItemViewPage({ params }: { params: Promise<{ businessId: string; itemId: string }> }) {
  const { businessId, itemId } = await params;
  const { user, access } = await requireModule(businessId, "inventory");
  const record = getInventoryItem(businessId, user.id, itemId);
  if (!record) notFound();
  const { item, inStock, showsCosts } = record;
  const { currency } = access.business;
  const unit = String(item.unit_name);
  const price = (minor: unknown) => (minor == null ? "Not set" : formatMoney(Number(minor), currency));
  const transferItem = { id: itemId, name: String(item.name), unit };
  const transferLocations = record.locations.map((row) => ({ id: row.id, code: row.code, name: row.name, isActive: Boolean(row.is_active), quantityMicros: row.quantity_micros }));
  const hasTransfers = record.movements.some((movement) => movement.source_type === STOCK_TRANSFER_SOURCE);
  const cards = [
    { label: "Sales price", value: price(item.sales_price_minor) },
    ...(showsCosts ? [{ label: "Purchase price", value: price(item.purchase_price_minor) }] : []),
    ...(inStock ? [
      { label: "On hand", value: `${formatQuantityMicros(record.quantityMicros)} ${unit}` },
      { label: "To receive", value: `${formatQuantityMicros(record.toReceiveMicros)} ${unit}` },
      { label: "To deliver", value: `${formatQuantityMicros(record.toDeliverMicros)} ${unit}` },
      ...(showsCosts ? [
        { label: "Average cost", value: formatUnitCostMicros(record.averageUnitCostMicros, currency) },
        { label: "Inventory value", value: formatMoney(record.valueMinor, currency) },
      ] : []),
    ] : []),
  ];

  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Inventory items", href: `/b/${businessId}/inventory/items` }, { label: String(item.name) }]} />
      <PageHeader
        stacked
        title={String(item.name)}
        badges={<Badge tone={item.is_active ? "success" : "neutral"}>{item.is_active ? "Active" : "Inactive"}</Badge>}
        meta={<p className="mt-1 tabular text-sm text-muted-foreground">{[item.sku, `Unit ${unit}`, item.item_type === "S" ? "Service" : null].filter(Boolean).join(" · ")}</p>}
      >
        <Button permission="edit" asChild><DetourLink back="pass" href={`/b/${businessId}/inventory/items/${itemId}/edit`}><Pencil className="size-4" /> Edit</DetourLink></Button>
        {inStock && (
          <>
            {Boolean(item.track_stock) && <Button press permission="create" asChild variant="secondary"><DetourLink back="cancel" href={`/b/${businessId}/purchases/goods-receipts/new?itemId=${itemId}`}><ArrowDownToLine className="size-4" /> Receive stock</DetourLink></Button>}
            {Boolean(item.track_stock) && <Button press permission="create" asChild variant="secondary"><DetourLink back="cancel" href={`/b/${businessId}/sales/delivery-notes/new?itemId=${itemId}`}><ArrowUpFromLine className="size-4" /> Deliver stock</DetourLink></Button>}
            <Button press permission="create" asChild variant="secondary"><DetourLink back="cancel" href={`/b/${businessId}/inventory/adjustments/new?itemId=${itemId}`}><SlidersHorizontal className="size-4" /> Adjust stock</DetourLink></Button>
            <TransferStockButton businessId={businessId} item={transferItem} locations={transferLocations} />
          </>
        )}
      </PageHeader>
      <div className="mb-6 flex flex-wrap gap-px overflow-hidden rounded-lg border border-border bg-border">
        {cards.map((card) => (
          <div key={card.label} className="min-w-32 flex-1 bg-surface-raised p-4">
            <p className="text-xs text-muted-foreground">{card.label}</p>
            <p className="money mt-1 text-lg font-semibold">{card.value}</p>
          </div>
        ))}
      </div>
      <article className="rounded-lg border border-border bg-surface-raised p-5 sm:p-6">
        <section>
          <h2 className="text-sm font-semibold">Overview</h2>
          <div className="mt-3 grid gap-4 text-sm sm:grid-cols-2">
            <p className="whitespace-pre-line text-muted-foreground">{String(item.description ?? "No description")}</p>
            <dl className="grid grid-cols-2 gap-2">
              <dt className="text-muted-foreground">Sales account</dt><dd className="text-right">{String(item.sales_account_name)}</dd>
              {Boolean(item.track_stock) && <><dt className="text-muted-foreground">Inventory asset</dt><dd className="text-right">{String(item.asset_account_name)}</dd></>}
              <dt className="text-muted-foreground">Cost of sales</dt><dd className="text-right">{String(item.cogs_account_name)}</dd>
            </dl>
          </div>
        </section>
        {inStock && record.usesLocations && (
          <section className={SECTION}>
            <h2 className="text-sm font-semibold">Stock by location</h2>
            <div className="mt-3 overflow-x-auto rounded-md border border-border">
              <table className="data-table min-w-table-md">
                <thead><tr><th>Location</th><th className="text-right!">Quantity</th>{showsCosts && <><th className="text-right!">Average cost</th><th className="text-right!">Value</th></>}<th className="w-12"><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {record.locations.map((row) => (
                    <tr key={row.id}>
                      <td><Link href={`/b/${businessId}/inventory/locations/${row.id}`} className="font-medium text-primary hover:underline">{row.code} · {row.name}</Link></td>
                      <td className="money text-right">{formatQuantityMicros(row.quantity_micros)} {unit}</td>
                      {showsCosts && <>
                        <td className="money text-right">{formatUnitCostMicros(row.average_unit_cost_micros, currency)}</td>
                        <td className="money text-right">{formatMoney(row.value_minor, currency)}</td>
                      </>}
                      <td><StockAtLocationActions businessId={businessId} item={transferItem} locations={transferLocations} locationId={row.id} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
        {inStock && (
          <section className={SECTION}>
            <h2 className="text-sm font-semibold">Recent movements</h2>
            {record.movements.length ? (
              <div className="mt-3 overflow-x-auto rounded-md border border-border">
                <table className="data-table min-w-table-lg">
                  <thead><tr><th>Date</th><th>Type</th>{record.usesLocations && <th>Location</th>}<th>Reference</th><th className="text-right!">Quantity</th>{showsCosts && <><th className="text-right!">Unit value</th><th className="text-right!">Value</th></>}{hasTransfers && <th className="w-12"><span className="sr-only">Actions</span></th>}</tr></thead>
                  <tbody>
                    {record.movements.map((movement) => (
                      <tr key={String(movement.id)}>
                        <td className="col-nowrap">{formatDate(String(movement.date))}</td>
                        <td>{movementTypeLabel(String(movement.movement_type), String(movement.source_type))}</td>
                        {record.usesLocations && <td>{String(movement.location_code)}</td>}
                        <td className="text-muted-foreground">{String(movement.description ?? "—")}</td>
                        <td className={`money col-nowrap text-right ${Number(movement.quantity_delta_micros) < 0 ? "text-danger" : ""}`}>{formatQuantityMicros(Number(movement.quantity_delta_micros))} {unit}</td>
                        {showsCosts && <>
                          <td className="money text-right">{formatUnitCostMicros(Number(movement.unit_cost_micros), currency)}</td>
                          <td className="money text-right">{formatMoney(Number(movement.value_delta_minor), currency)}</td>
                        </>}
                        {hasTransfers && <td>{movement.source_type === STOCK_TRANSFER_SOURCE && <DeleteStockTransferButton businessId={businessId} transferId={String(movement.source_id)} description={String(movement.description ?? "")} />}</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="mt-2 text-sm text-muted-foreground">No stock movements yet.</p>}
          </section>
        )}
        <section className={SECTION}>
          <h2 className="text-sm font-semibold">Purchases</h2>
          {record.purchases.length ? (
            <DocumentsTable
              businessId={businessId}
              path="purchases/orders"
              headings={{ document: "Purchase order", party: "Supplier", quantity: "Ordered", done: "Received" }}
              rows={record.purchases.map((row) => ({ lineId: row.line_id, id: row.id, number: row.order_number, party: row.supplier_name, status: row.status, quantityMicros: row.ordered_micros, doneMicros: row.received_micros, counts: row.status === "issued" || row.status === "closed" }))}
              inStock={inStock && Boolean(item.track_stock)}
            />
          ) : <p className="mt-2 text-sm text-muted-foreground">No purchase orders reference this item.</p>}
        </section>
        <section className={SECTION}>
          <h2 className="text-sm font-semibold">Sales</h2>
          {record.sales.length ? (
            <DocumentsTable
              businessId={businessId}
              path="sales/invoices"
              headings={{ document: "Sales invoice", party: "Customer", quantity: "Required", done: "Delivered" }}
              rows={record.sales.map((row) => ({ lineId: row.line_id, id: row.id, number: row.invoice_number, party: row.customer_name, status: row.document_status, quantityMicros: row.required_micros, doneMicros: row.delivered_micros, counts: row.document_status === "posted" }))}
              inStock={inStock && Boolean(item.track_stock)}
            />
          ) : <p className="mt-2 text-sm text-muted-foreground">No sales invoices reference this item.</p>}
        </section>
      </article>
    </div>
  );
}

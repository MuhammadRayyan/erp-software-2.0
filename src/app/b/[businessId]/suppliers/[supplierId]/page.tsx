import { purchaseDocumentName } from "@/modules/documents/engine/purchase-document-name";
import { DOCUMENT_WORDS } from "@/modules/documents/document-words";
import { getPaymentTermRules } from "@/modules/payment-terms/payment-terms-service";
import { termLabel } from "@/modules/payment-terms/terms";
import { DetourLink } from "@/components/detour-link";
import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { Pencil } from "lucide-react";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/status-badge";
import { TabNav } from "@/components/ui/tab-indicator";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { formatDate, formatMoney, getBusinessTodayIso, getBusinessDateIso } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { getPartyCreditOverview } from "@/modules/settlement/party-credit-service";
import { PartyCreditOverview } from "@/modules/settlement/party-credit-overview";
import { PartyRefunds } from "@/modules/settlement/party-refunds";
import { listRefundsForParty } from "@/modules/settlement/refund-service";
import { formatCustomFieldValue } from "@/modules/custom-fields/custom-field-display";
import { getCustomFieldValuesForEntities, listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { listDebitNotes } from "@/modules/debit-notes/debit-note-service";
import { listPurchaseInvoices } from "@/modules/purchase-invoices/purchase-invoice-service";
import { listPurchaseOrders } from "@/modules/purchase-orders/purchase-order-service";
import { quoteStatus } from "@/modules/documents/quote-status";
import { listPurchaseQuotes } from "@/modules/purchase-quotes/purchase-quote-service";
import { getSupplierAccountingSummary } from "@/modules/reports/supplier-statement-service";
import { PartyStatementPanel } from "@/modules/reports/party-statement-panel";
import { listSupplierPayments } from "@/modules/supplier-payments/supplier-payment-service";
import { getSupplier } from "@/modules/suppliers/supplier-service";
import { DocumentNumberLink, PartyDetailsCard, PartyDocumentList, owedFigures, PartyFigures, PartySubNav } from "@/modules/shared/party-page";
import { partyAddressLines } from "@/modules/shared/party-identity";
import { taxIdLabel } from "@/modules/tax/trn-validation";

const TABS = ["overview", "transactions", "statement", "credit"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABELS: Record<Tab, string> = { overview: "Overview", transactions: "Transactions", statement: "Statement", credit: "Credit" };

const DOCUMENT_VIEWS = ["invoices", "payments", "debit-notes", "refunds", "orders", "quotes"] as const;
type DocumentView = (typeof DOCUMENT_VIEWS)[number];

export default async function SupplierPage({ params, searchParams }: {
  params: Promise<{ businessId: string; supplierId: string }>;
  searchParams: Promise<{ tab?: string; view?: string; from?: string; to?: string; currency?: string }>;
}) {
  const { businessId, supplierId } = await params;
  const query = await searchParams;
  const { user, access } = await requireModule(businessId, "purchases");
  const supplier = getSupplier(businessId, user.id, supplierId);
  if (!supplier) notFound();
  const currency = access.business.currency;
  const pageHref = `/b/${businessId}/suppliers/${supplierId}`;
  const summary = getSupplierAccountingSummary(businessId, user.id, supplierId);
  const credit = getPartyCreditOverview(businessId, user.id, "supplier", supplierId);

  const visibleTabs = TABS.filter((tab) => tab !== "credit" || credit.sources.length > 0);
  const tab: Tab = (visibleTabs as readonly string[]).includes(query.tab ?? "") ? (query.tab as Tab) : "overview";
  const tabHref = (key: Tab) => (key === "overview" ? pageHref : `${pageHref}?tab=${key}`);

  return <div className="page-container">
    <Breadcrumbs businessId={businessId} items={[{ label: "Suppliers", href: `/b/${businessId}/suppliers` }, { label: supplier.name }]} />
    <PageHeader
      title={supplier.name}
      badges={!supplier.isActive && <Badge tone="neutral">Inactive</Badge>}
      description={`Added ${formatDate(getBusinessDateIso(supplier.createdAt))}`}
    >
      <Button press permission="edit" asChild variant="secondary"><DetourLink back="pass" href={`${pageHref}/edit`}><Pencil className="size-4" /> Edit</DetourLink></Button>
    </PageHeader>
    <PartyFigures
      label="Supplier accounting summary"
      figures={[
        ...owedFigures(DOCUMENT_WORDS.youOwe, { balanceMinor: summary.outstandingMinor, unusedMinor: credit.totalBaseMinor, currency, owedHref: tabHref("statement"), unusedHref: tabHref("credit") }),
        { label: "Total purchased", value: formatMoney(summary.totalPurchasedMinor, currency), href: tabHref("transactions") },
        { label: "Total paid", value: formatMoney(summary.totalPaidMinor - summary.totalRefundedMinor, currency), href: `${pageHref}?tab=transactions&view=payments` },
        { label: "Debit notes", value: formatMoney(summary.totalDebitedMinor, currency), href: `${pageHref}?tab=transactions&view=debit-notes` },
      ]}
    />
    <TabNav className="mb-5" ariaLabel="Supplier sections" active={tab} items={visibleTabs.map((key) => ({ key, label: TAB_LABELS[key], href: tabHref(key) }))} />

    {tab === "overview" && <SupplierOverview businessId={businessId} userId={user.id} supplier={supplier} />}
    {tab === "transactions" && <SupplierTransactions businessId={businessId} userId={user.id} supplierId={supplierId} supplierName={supplier.name} pageHref={pageHref} view={query.view} />}
    {tab === "statement" && (
      <PartyStatementPanel business={access.business} userId={user.id} side="supplier" partyId={supplierId} filters={query} />
    )}
    {tab === "credit" && (
      <PartyCreditOverview businessId={businessId} side="supplier" baseCurrencyCode={currency} today={getBusinessTodayIso()} totalBaseMinor={credit.totalBaseMinor} sources={credit.sources.map((source) => ({ kind: source.kind, sourceId: source.sourceId, number: source.number, date: source.date, currencyCode: source.currencyCode, minorUnit: source.minorUnit, totalMinor: source.totalMinor, allocatedMinor: source.allocatedMinor, refundedMinor: source.refundedMinor, refunds: source.refunds, unallocatedMinor: source.unallocatedMinor, openDocuments: source.openDocuments, bankAccounts: source.bankAccounts, startAccountId: source.startAccountId }))} />
    )}
  </div>;
}

type Supplier = NonNullable<ReturnType<typeof getSupplier>>;

function SupplierOverview({ businessId, userId, supplier }: { businessId: string; userId: string; supplier: Supplier }) {
  const definitions = listCustomFieldDefinitions(businessId, userId, "supplier");
  const values = definitions.length ? getCustomFieldValuesForEntities(businessId, userId, "supplier", [supplier.id]).get(supplier.id) ?? {} : {};
  return <div className="grid items-start gap-5 lg:grid-cols-[1.5fr_1fr]">
    <div className="space-y-5">
    <PartyDetailsCard
      title="Details"
      details={[
        { label: "Email", value: supplier.email },
        { label: "Phone", value: supplier.phone },
        { label: supplier.trn ? taxIdLabel(supplier.trn) : "TRN", value: supplier.trn && <span className="tabular">{supplier.trn}</span> },
        ...(supplier.electronicAddress ? [{ label: "TIN No.", value: <span className="tabular">{supplier.electronicAddress}</span> }] : []),
        { label: "Payment terms", value: termLabel(supplier, getPaymentTermRules(businessId, userId, "purchases")) },
        { label: "Address", value: partyAddressLines(supplier).join("\n"), wide: true },
      ]}
    />
    {definitions.length > 0 && (
      <PartyDetailsCard
        title="Custom fields"
        details={definitions.map((definition) => ({ label: definition.name, value: formatCustomFieldValue(definition.fieldType, values[definition.id]) }))}
      />
    )}
    </div>
  </div>;
}

function SupplierTransactions({ businessId, userId, supplierId, supplierName, pageHref, view: requestedView }: {
  businessId: string; userId: string; supplierId: string; supplierName: string; pageHref: string; view?: string;
}) {
  const invoices = listPurchaseInvoices(businessId, userId, { supplierId });
  const payments = listSupplierPayments(businessId, userId, supplierId);
  const debitNotes = listDebitNotes(businessId, userId, { supplierId });
  const refunds = listRefundsForParty(businessId, userId, "supplier", supplierId);
  const orders = listPurchaseOrders(businessId, userId, { supplierId, withInvoicing: false }).filter((order) => order.status !== "superseded");
  const quotes = listPurchaseQuotes(businessId, userId, { supplierId, onlyLatest: true });
  const href = (key: DocumentView) => `${pageHref}?tab=transactions&view=${key}`;
  const base = `/b/${businessId}/purchases`;
  const counts: Record<DocumentView, number> = { invoices: invoices.length, payments: payments.length, "debit-notes": debitNotes.length, refunds: refunds.length, orders: orders.length, quotes: quotes.length };
  // With no choice made, open the first kind of document this party has.
  const view: DocumentView = (DOCUMENT_VIEWS as readonly string[]).includes(requestedView ?? "")
    ? (requestedView as DocumentView)
    : DOCUMENT_VIEWS.find((key) => counts[key] > 0) ?? "invoices";
  const labels: Record<DocumentView, string> = { invoices: "Purchase invoices", payments: "Payments", "debit-notes": "Debit notes", refunds: "Refunds", orders: "Orders", quotes: "Quotes" };

  return <>
    <PartySubNav ariaLabel="Transaction types" active={view} items={DOCUMENT_VIEWS.map((key) => ({ key, label: labels[key], count: counts[key], href: href(key) }))} />
    {view === "invoices" && <PartyDocumentList
      label="Purchase invoices" rows={invoices} emptyText="No purchase invoices" minWidth="min-w-table-lg"
      viewAllHref={`${base}/invoices?supplierId=${supplierId}`}
      columns={[
        { header: "Invoice", cell: (row) => <DocumentNumberLink href={`${base}/invoices/${row.id}`}>{purchaseDocumentName({ supplierInvoiceNumber: row.supplier_invoice_number, internalNumber: row.internal_number })}</DocumentNumberLink> },
        { header: "Date", cell: (row) => formatDate(row.invoice_date) },
        { header: "Total", align: "right", cell: (row) => formatMoney(row.total_minor, row.currency_code, row.currency_minor_unit) },
        { header: "Balance", align: "right", cell: (row) => (row.document_status === "posted" ? formatMoney(row.balanceMinor, row.currency_code, row.currency_minor_unit) : "—") },
        { header: "Status", cell: (row) => <StatusBadge status={row.paymentStatus ?? row.document_status} /> },
      ]}
    />}
    {view === "payments" && <PartyDocumentList
      label="Payments" rows={payments} emptyText="No payments"
      viewAllHref={`${base}/payments?q=${encodeURIComponent(supplierName)}`}
      columns={[
        { header: "Payment", cell: (row) => <DocumentNumberLink href={`${base}/payments/${row.id}`}>{row.payment_number}</DocumentNumberLink> },
        { header: "Date", cell: (row) => formatDate(row.date) },
        { header: "Invoice", cell: (row) => (row.invoice_id ? <Link href={`${base}/invoices/${row.invoice_id}`} className="tabular text-primary hover:underline">{row.internal_number}</Link> : <span className="text-muted-foreground">Unallocated</span>) },
        { header: "Reference", cell: (row) => <span className="text-muted-foreground">{row.reference || "—"}</span> },
        { header: "Amount", align: "right", cell: (row) => formatMoney(row.amount_minor, row.currency_code, row.currency_minor_unit) },
      ]}
    />}
    {view === "debit-notes" && <PartyDocumentList
      label="Debit notes" rows={debitNotes} emptyText="No debit notes"
      viewAllHref={`${base}/debit-notes?supplierId=${supplierId}`}
      columns={[
        { header: "Debit note", cell: (row) => <DocumentNumberLink href={`${base}/debit-notes/${row.id}`}>{row.debit_note_number}</DocumentNumberLink> },
        { header: "Date", cell: (row) => formatDate(row.debit_note_date) },
        { header: "Reference", cell: (row) => <span className="text-muted-foreground">{row.reference || "—"}</span> },
        { header: "Total", align: "right", cell: (row) => formatMoney(row.total_minor, row.currency_code, row.currency_minor_unit) },
        { header: "Status", cell: (row) => <StatusBadge status={row.document_status} /> },
      ]}
    />}
    {view === "refunds" && <PartyRefunds businessId={businessId} side="supplier" partyName={supplierName} rows={refunds} />}
    {view === "orders" && <PartyDocumentList
      label="Orders" rows={orders} emptyText="No purchase orders"
      viewAllHref={`${base}/orders?supplierId=${supplierId}`}
      columns={[
        { header: "Order", cell: (row) => <DocumentNumberLink href={`${base}/orders/${row.id}`}>{row.order_number}</DocumentNumberLink> },
        { header: "Date", cell: (row) => formatDate(row.date) },
        { header: "Reference", cell: (row) => <span className="text-muted-foreground">{row.reference || "—"}</span> },
        { header: "Total", align: "right", cell: (row) => formatMoney(row.total_minor, row.currency_code, row.currency_minor_unit) },
        { header: "Status", cell: (row) => <StatusBadge status={row.status} /> },
      ]}
    />}
    {view === "quotes" && <PartyDocumentList
      label="Quotes" rows={quotes} emptyText="No purchase quotes"
      viewAllHref={`${base}/quotes?supplierId=${supplierId}`}
      columns={[
        { header: "Quote", cell: (row) => <DocumentNumberLink href={`${base}/quotes/${row.id}`}>{row.quote_number}</DocumentNumberLink> },
        { header: "Date", cell: (row) => formatDate(row.date) },
        { header: "Valid until", cell: (row) => (row.expected_date ? formatDate(row.expected_date) : "—") },
        { header: "Total", align: "right", cell: (row) => formatMoney(row.total_minor, row.currency_code, row.currency_minor_unit) },
        { header: "Status", cell: (row) => <StatusBadge status={quoteStatus(row.documentStatus, row.expected_date)} /> },
      ]}
    />}
  </>;
}

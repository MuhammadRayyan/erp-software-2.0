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
import { getCustomer } from "@/modules/customers/customer-service";
import { listProjects } from "@/modules/projects/project-service";
import { ProjectCustomerRoleBadge, ProjectStatusBadge } from "@/modules/projects/project-status";
import { listReceiptsForCustomer } from "@/modules/receipts/receipt-service";
import { getCustomerAccountingSummary } from "@/modules/reports/customer-statement-service";
import { PartyStatementPanel } from "@/modules/reports/party-statement-panel";
import { listCreditNotes } from "@/modules/sales-credit-notes/credit-note-service";
import { listInvoicesForCustomer } from "@/modules/sales-invoices/invoice-service";
import { DocumentStatusBadge, PaymentStatusBadge } from "@/modules/sales-invoices/invoice-status";
import { listSalesOrders } from "@/modules/sales-orders/sales-order-service";
import { quoteStatus } from "@/modules/documents/quote-status";
import { listSalesQuotes } from "@/modules/sales-quotes/quote-service";
import { DocumentNumberLink, PartyDetailsCard, PartyDocumentList, PartyFigures, PartySubNav } from "@/modules/shared/party-page";
import { partyAddressLines } from "@/modules/shared/party-identity";
import { taxIdLabel } from "@/modules/tax/trn-validation";
import { BUYER_DELIVERY_OPTIONS } from "@/modules/einvoicing/domain/codelists/buyer-delivery";

const TABS = ["overview", "transactions", "statement", "credit", "projects"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABELS: Record<Tab, string> = { overview: "Overview", transactions: "Transactions", statement: "Statement", credit: "Credit", projects: "Projects" };

const DOCUMENT_VIEWS = ["invoices", "receipts", "credit-notes", "refunds", "orders", "quotes"] as const;
type DocumentView = (typeof DOCUMENT_VIEWS)[number];

export default async function CustomerPage({ params, searchParams }: {
  params: Promise<{ businessId: string; customerId: string }>;
  searchParams: Promise<{ tab?: string; view?: string; from?: string; to?: string; currency?: string }>;
}) {
  const { businessId, customerId } = await params;
  const query = await searchParams;
  const { user, access } = await requireModule(businessId, "sales");
  const customer = getCustomer(businessId, user.id, customerId);
  if (!customer) notFound();
  const currency = access.business.currency;
  const pageHref = `/b/${businessId}/customers/${customerId}`;
  const summary = getCustomerAccountingSummary(businessId, user.id, customerId);
  const credit = getPartyCreditOverview(businessId, user.id, "customer", customerId);
  const canViewProjects = access.modules.includes("projects");

  const visibleTabs = TABS.filter((tab) => (tab === "credit" ? credit.sources.length > 0 : tab === "projects" ? canViewProjects : true));
  const tab: Tab = (visibleTabs as readonly string[]).includes(query.tab ?? "") ? (query.tab as Tab) : "overview";
  const tabHref = (key: Tab) => (key === "overview" ? pageHref : `${pageHref}?tab=${key}`);

  return <div className="page-container">
    <Breadcrumbs businessId={businessId} items={[{ label: "Customers", href: `/b/${businessId}/customers` }, { label: customer.name }]} />
    <PageHeader
      title={customer.name}
      badges={!customer.isActive && <Badge tone="neutral">Inactive</Badge>}
      description={`Added ${formatDate(getBusinessDateIso(customer.createdAt))}`}
    >
      <Button press permission="edit" asChild variant="secondary"><DetourLink back="pass" href={`${pageHref}/edit`}><Pencil className="size-4" /> Edit</DetourLink></Button>
    </PageHeader>
    <PartyFigures
      label="Customer accounting summary"
      figures={[
        { label: "Outstanding", value: formatMoney(summary.outstandingMinor, currency), href: summary.outstandingMinor ? tabHref("statement") : undefined },
        { label: "Total invoiced", value: formatMoney(summary.totalInvoicedMinor, currency), href: tabHref("transactions") },
        { label: "Total received", value: formatMoney(summary.totalReceivedMinor - summary.totalRefundedMinor, currency), href: `${pageHref}?tab=transactions&view=receipts` },
        { label: "Credit notes", value: formatMoney(summary.totalCreditedMinor, currency), href: `${pageHref}?tab=transactions&view=credit-notes` },
        { label: "Unused credit", value: formatMoney(credit.totalBaseMinor, currency), href: credit.sources.length ? tabHref("credit") : undefined },
      ]}
    />
    <TabNav className="mb-5" ariaLabel="Customer sections" active={tab} items={visibleTabs.map((key) => ({ key, label: TAB_LABELS[key], href: tabHref(key) }))} />

    {tab === "overview" && <CustomerOverview businessId={businessId} userId={user.id} customer={customer} currency={currency} />}
    {tab === "transactions" && <CustomerTransactions businessId={businessId} userId={user.id} customerId={customerId} customerName={customer.name} pageHref={pageHref} view={query.view} />}
    {tab === "statement" && (
      <PartyStatementPanel business={access.business} userId={user.id} side="customer" partyId={customerId} filters={query} />
    )}
    {tab === "credit" && (
      <PartyCreditOverview businessId={businessId} side="customer" baseCurrencyCode={currency} today={getBusinessTodayIso()} totalBaseMinor={credit.totalBaseMinor} sources={credit.sources.map((source) => ({ kind: source.kind, sourceId: source.sourceId, number: source.number, date: source.date, currencyCode: source.currencyCode, minorUnit: source.minorUnit, totalMinor: source.totalMinor, allocatedMinor: source.allocatedMinor, refundedMinor: source.refundedMinor, refunds: source.refunds, unallocatedMinor: source.unallocatedMinor, openDocuments: source.openDocuments, bankAccounts: source.bankAccounts, startAccountId: source.startAccountId }))} />
    )}
    {tab === "projects" && <CustomerProjects businessId={businessId} userId={user.id} customerId={customerId} currency={currency} />}
  </div>;
}

type Customer = NonNullable<ReturnType<typeof getCustomer>>;

function CustomerOverview({ businessId, userId, customer, currency }: { businessId: string; userId: string; customer: Customer; currency: string }) {
  const definitions = listCustomFieldDefinitions(businessId, userId, "customer");
  const values = definitions.length ? getCustomFieldValuesForEntities(businessId, userId, "customer", [customer.id]).get(customer.id) ?? {} : {};
  return <div className="grid items-start gap-5 lg:grid-cols-[1.5fr_1fr]">
    <div className="space-y-5">
    <PartyDetailsCard
      title="Details"
      details={[
        { label: "Email", value: customer.email },
        { label: "Phone", value: customer.phone },
        { label: customer.trn ? taxIdLabel(customer.trn) : "TRN", value: customer.trn && <span className="tabular">{customer.trn}</span> },
        ...(customer.tin ? [{ label: "TIN", value: <span className="tabular">{customer.tin}</span> }] : []),
        ...(customer.einvoiceDelivery !== "network" ? [{ label: "E-invoice delivery", value: BUYER_DELIVERY_OPTIONS.find((option) => option.value === customer.einvoiceDelivery)?.label }] : []),
        ...(customer.einvoiceSameTaxGroup ? [{ label: "E-invoice", value: "Same tax group (no e-invoice)" }] : []),
        ...(customer.electronicAddress ? [{ label: "Peppol ID", value: <span className="tabular">{customer.electronicAddressScheme ? `${customer.electronicAddressScheme}:` : ""}{customer.electronicAddress}</span> }] : []),
        { label: "Payment terms", value: termLabel(customer, getPaymentTermRules(businessId, userId, "sales")) },
        { label: "Credit limit", value: customer.creditLimitMinor ? <span className="money">{formatMoney(customer.creditLimitMinor, currency)}</span> : "No limit" },
        { label: "Address", value: partyAddressLines(customer).join("\n") },
        { label: "Delivery address", value: customer.deliveryAddress || (partyAddressLines(customer).length ? "Same as address" : "") },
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

function CustomerTransactions({ businessId, userId, customerId, customerName, pageHref, view: requestedView }: {
  businessId: string; userId: string; customerId: string; customerName: string; pageHref: string; view?: string;
}) {
  const invoices = listInvoicesForCustomer(businessId, userId, customerId);
  const receipts = listReceiptsForCustomer(businessId, userId, customerId);
  const creditNotes = listCreditNotes(businessId, userId, { customerId });
  const refunds = listRefundsForParty(businessId, userId, "customer", customerId);
  const orders = listSalesOrders(businessId, userId, { customerId, onlyLatest: true, withInvoicing: false });
  const quotes = listSalesQuotes(businessId, userId, { customerId, onlyLatest: true });
  const href = (key: DocumentView) => `${pageHref}?tab=transactions&view=${key}`;
  const base = `/b/${businessId}/sales`;
  const counts: Record<DocumentView, number> = { invoices: invoices.length, receipts: receipts.length, "credit-notes": creditNotes.length, refunds: refunds.length, orders: orders.length, quotes: quotes.length };
  // With no choice made, open the first kind of document this party has.
  const view: DocumentView = (DOCUMENT_VIEWS as readonly string[]).includes(requestedView ?? "")
    ? (requestedView as DocumentView)
    : DOCUMENT_VIEWS.find((key) => counts[key] > 0) ?? "invoices";
  const labels: Record<DocumentView, string> = { invoices: "Invoices", receipts: "Receipts", "credit-notes": "Credit notes", refunds: "Refunds", orders: "Orders", quotes: "Quotes" };

  return <>
    <PartySubNav ariaLabel="Transaction types" active={view} items={DOCUMENT_VIEWS.map((key) => ({ key, label: labels[key], count: counts[key], href: href(key) }))} />
    {view === "invoices" && <PartyDocumentList
      label="Invoices" rows={invoices} emptyText="No invoices" minWidth="min-w-table-lg"
      viewAllHref={`${base}/invoices?customerId=${customerId}`}
      columns={[
        { header: "Invoice", cell: (row) => <DocumentNumberLink href={`${base}/invoices/${row.id}`}>{row.invoiceNumber}</DocumentNumberLink> },
        { header: "Date", cell: (row) => formatDate(row.invoiceDate) },
        { header: "Due", cell: (row) => (row.dueDate ? formatDate(row.dueDate) : "—") },
        { header: "Total", align: "right", cell: (row) => formatMoney(row.totalMinor, row.currencyCode, row.currencyMinorUnit) },
        { header: "Balance", align: "right", cell: (row) => (row.documentStatus === "posted" ? formatMoney(row.balanceMinor, row.currencyCode, row.currencyMinorUnit) : "—") },
        { header: "Status", cell: (row) => <div className="flex gap-1.5"><DocumentStatusBadge status={row.documentStatus} />{row.paymentStatus && <PaymentStatusBadge status={row.paymentStatus} />}</div> },
      ]}
    />}
    {view === "receipts" && <PartyDocumentList
      label="Receipts" rows={receipts} emptyText="No receipts"
      viewAllHref={`${base}/receipts?q=${encodeURIComponent(customerName)}`}
      columns={[
        { header: "Receipt", cell: (row) => <DocumentNumberLink href={`${base}/receipts/${row.id}`}>{row.receipt_number}</DocumentNumberLink> },
        { header: "Date", cell: (row) => formatDate(row.date) },
        { header: "Invoice", cell: (row) => (row.invoice_id ? <Link href={`${base}/invoices/${row.invoice_id}`} className="tabular text-primary hover:underline">{row.invoice_number}</Link> : <span className="text-muted-foreground">Unallocated</span>) },
        { header: "Reference", cell: (row) => <span className="text-muted-foreground">{row.reference || "—"}</span> },
        { header: "Amount", align: "right", cell: (row) => formatMoney(row.amount_minor, row.currency_code, row.currency_minor_unit) },
      ]}
    />}
    {view === "credit-notes" && <PartyDocumentList
      label="Credit notes" rows={creditNotes} emptyText="No credit notes"
      viewAllHref={`${base}/credit-notes?customerId=${encodeURIComponent(customerName)}`}
      columns={[
        { header: "Credit note", cell: (row) => <DocumentNumberLink href={`${base}/credit-notes/${row.id}`}>{row.credit_note_number}</DocumentNumberLink> },
        { header: "Date", cell: (row) => formatDate(row.date) },
        { header: "Invoice", cell: (row) => <Link href={`${base}/invoices/${row.source_invoice_id}`} className="tabular text-primary hover:underline">{row.invoice_number}</Link> },
        { header: "Total", align: "right", cell: (row) => formatMoney(row.total_minor, row.currency_code, row.currency_minor_unit) },
        { header: "Status", cell: (row) => <StatusBadge status={row.document_status} /> },
      ]}
    />}
    {view === "refunds" && <PartyRefunds businessId={businessId} side="customer" partyName={customerName} rows={refunds} />}
    {view === "orders" && <PartyDocumentList
      label="Orders" rows={orders} emptyText="No sales orders"
      viewAllHref={`${base}/orders?customerId=${customerId}`}
      columns={[
        { header: "Order", cell: (row) => <DocumentNumberLink href={`${base}/orders/${row.id}`}>{row.order_number}</DocumentNumberLink> },
        { header: "Date", cell: (row) => formatDate(row.date) },
        { header: "Reference", cell: (row) => <span className="text-muted-foreground">{row.reference || "—"}</span> },
        { header: "Total", align: "right", cell: (row) => formatMoney(row.total_minor, row.currency_code, row.currency_minor_unit) },
        { header: "Status", cell: (row) => <StatusBadge status={row.documentStatus} /> },
      ]}
    />}
    {view === "quotes" && <PartyDocumentList
      label="Quotes" rows={quotes} emptyText="No sales quotes"
      viewAllHref={`${base}/quotes?customerId=${customerId}`}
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

function CustomerProjects({ businessId, userId, customerId, currency }: { businessId: string; userId: string; customerId: string; currency: string }) {
  const projects = listProjects(businessId, userId, customerId);
  return <PartyDocumentList
    label="Projects" rows={projects} emptyText="No projects for this customer" minWidth="min-w-table-lg"
    columns={[
      { header: "Project", cell: (project) => <Link href={`/b/${businessId}/projects/${project.id}`} className="font-medium text-primary hover:underline"><span className="tabular text-muted-foreground">{project.code}</span> · {project.name}</Link> },
      { header: "Role", cell: (project) => <ProjectCustomerRoleBadge role={project.customerRole ?? (project.customerId === customerId ? "primary_client" : "co_client")} /> },
      { header: "Status", cell: (project) => <ProjectStatusBadge status={project.status} /> },
      { header: "Revenue", align: "right", cell: (project) => formatMoney(project.revenueMinor, currency) },
      { header: "Cost", align: "right", cell: (project) => formatMoney(project.costMinor, currency) },
      { header: "Profit", align: "right", cell: (project) => <span className="font-medium">{formatMoney(project.profitMinor, currency)}</span> },
    ]}
  />;
}

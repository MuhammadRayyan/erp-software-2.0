import Link from "@/components/ui/link";
import { CircleDollarSign, FilePlus2, FolderKanban, Mail, Pencil, Phone, ScrollText, Tag } from "lucide-react";
import { notFound } from "next/navigation";
import { NoticeToast } from "@/components/notice-toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDate, formatMoney } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { formatCustomFieldValue } from "@/modules/custom-fields/custom-field-display";
import { getCustomFieldValuesForEntities, listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { getCustomer } from "@/modules/customers/customer-service";
import { listProjects } from "@/modules/projects/project-service";
import { ProjectCustomerRoleBadge, ProjectStatusBadge } from "@/modules/projects/project-status";
import { listReceiptsForCustomer } from "@/modules/receipts/receipt-service";
import { getCustomerAccountingSummary } from "@/modules/reports/customer-statement-service";
import { listInvoicesForCustomer } from "@/modules/sales-invoices/invoice-service";
import { DocumentStatusBadge, PaymentStatusBadge } from "@/modules/sales-invoices/invoice-status";
import { Breadcrumbs } from "@/components/breadcrumbs";

import { partyAddressLines } from "@/modules/shared/party-identity";
import { taxIdLabel } from "@/modules/tax/trn-validation";

export default async function CustomerPage({ params, searchParams }: { params: Promise<{ businessId: string; customerId: string }>; searchParams: Promise<{ notice?: string }> }) {
  const { businessId, customerId } = await params;
  const { notice } = await searchParams;
  const { user, access } = await requireModule(businessId, "sales");
  const customer = getCustomer(businessId, user.id, customerId);
  if (!customer) notFound();
  const customFieldDefinitions = listCustomFieldDefinitions(businessId, user.id, "customer");
  const customFieldValues = customFieldDefinitions.length
    ? getCustomFieldValuesForEntities(businessId, user.id, "customer", [customerId]).get(customerId) ?? {}
    : {};
  const invoices = listInvoicesForCustomer(businessId, user.id, customerId);
  const receipts = listReceiptsForCustomer(businessId, user.id, customerId);
  const summary = getCustomerAccountingSummary(businessId, user.id, customerId);
  const canViewProjects = access.modules.includes("projects");
  const projects = canViewProjects ? listProjects(businessId, user.id, customerId) : [];
  const currency = access.business.currency;
  return <div className="page-container">
    <NoticeToast message={notice} />
    <Breadcrumbs
      businessId={businessId}
      items={[
        { label: "Customers", href: `/b/${businessId}/customers` },
        { label: customer.name },
      ]}
    />
    <div className="page-header">
      <div><h1 className="page-title mb-2 flex items-center gap-2">{customer.name} {!customer.isActive && <Badge tone="neutral">Inactive</Badge>}</h1><p className="page-description">Added {formatDate(customer.createdAt.slice(0, 10))}</p></div>
      <div className="flex flex-wrap gap-2"><Button permission="create" asChild><Link href={`/b/${businessId}/sales/invoices/new?customerId=${customerId}`}><FilePlus2 className="size-4" /> New Invoice</Link></Button>{summary.outstandingMinor > 0 && <Button press permission="create" asChild variant="secondary"><Link href={`/b/${businessId}/sales/receipts/new?customerId=${customerId}`}><CircleDollarSign className="size-4" /> Record Receipt</Link></Button>}<Button press permission={"edit"} asChild variant="secondary"><Link href={`/b/${businessId}/customers/${customerId}/edit`}><Pencil className="size-4" /> Edit</Link></Button><Button asChild variant="secondary"><Link href={`/b/${businessId}/customers/${customerId}/statement`}><ScrollText className="size-4" /> Statement</Link></Button></div>
    </div>
    <section aria-label="Customer accounting summary" className="mb-5 grid gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-3"><div className="bg-surface-raised px-4 py-3"><p className="text-xs text-muted-foreground">Outstanding · Base</p><p className="money mt-1 text-base font-semibold">{formatMoney(summary.outstandingMinor, currency)}</p></div><div className="bg-surface-raised px-4 py-3"><p className="text-xs text-muted-foreground">Total Invoiced · Base</p><p className="money mt-1 text-base font-semibold">{formatMoney(summary.totalInvoicedMinor, currency)}</p></div><div className="bg-surface-raised px-4 py-3"><p className="text-xs text-muted-foreground">Total Received · Base</p><p className="money mt-1 text-base font-semibold">{formatMoney(summary.totalReceivedMinor, currency)}</p></div></section>
    <div className="grid gap-5 lg:grid-cols-[0.7fr_1.3fr]">
      <div className="space-y-5">
      <section className="rounded-lg border border-border bg-surface-raised p-5"><h2 className="text-base font-semibold">Contact details</h2><dl className="mt-4 space-y-4"><div><dt className="text-xs text-muted-foreground">Email</dt><dd className="mt-1 flex items-center gap-2"><Mail className="size-4 text-muted-foreground" />{customer.email || "Not provided"}</dd></div><div><dt className="text-xs text-muted-foreground">Phone</dt><dd className="mt-1 flex items-center gap-2"><Phone className="size-4 text-muted-foreground" />{customer.phone || "Not provided"}</dd></div><div><dt className="text-xs text-muted-foreground">Payment Terms</dt><dd className="mt-1 text-sm">{customer.paymentTermsDays ? `${customer.paymentTermsDays} days` : "Immediate / None"}</dd></div><div><dt className="text-xs text-muted-foreground">Credit Limit</dt><dd className="mt-1 text-sm">{customer.creditLimitMinor ? formatMoney(customer.creditLimitMinor, customer.defaultCurrencyCode) : "No limit"}</dd></div><div><dt className="text-xs text-muted-foreground">{customer.trn ? taxIdLabel(customer.trn) : "TRN"}</dt><dd className="mt-1 text-sm">{customer.trn || "Not provided"}</dd></div><div><dt className="text-xs text-muted-foreground">Address</dt><dd className="mt-1 whitespace-pre-wrap text-sm">{partyAddressLines(customer).join("\n") || "Not provided"}</dd></div><div><dt className="text-xs text-muted-foreground">Delivery Address</dt><dd className="mt-1 whitespace-pre-wrap text-sm">{customer.deliveryAddress || "Same as address"}</dd></div>{customer.legalName && <div><dt className="text-xs text-muted-foreground">Legal name</dt><dd className="mt-1 tabular">{customer.legalName}</dd></div>}{customer.electronicAddress && <div><dt className="text-xs text-muted-foreground">Electronic address</dt><dd className="mt-1 tabular">{customer.electronicAddressScheme ? `${customer.electronicAddressScheme}:${customer.electronicAddress}` : customer.electronicAddress}</dd></div>}</dl></section>
      {customFieldDefinitions.length > 0 && (
        <section aria-label="Custom fields" className="rounded-lg border border-border bg-surface-raised p-5">
          <div className="flex items-center gap-2">
            <Tag className="size-4 text-muted-foreground" aria-hidden />
            <h2 className="text-base font-semibold">Custom Fields</h2>
          </div>
          <dl className="mt-4 grid gap-x-6 gap-y-4 sm:grid-cols-2">
            {customFieldDefinitions.map((definition) => (
              <div key={definition.id} className="border-l-2 border-border-strong pl-3">
                <dt className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                  {definition.name}
                </dt>
                <dd className="mt-0.5 text-sm font-medium text-foreground">
                  {formatCustomFieldValue(definition.fieldType, customFieldValues[definition.id])}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      </div>
      <section className="data-panel"><div className="flex h-12 items-center justify-between border-b border-border px-4"><h2 className="font-semibold">Recent Invoices</h2>{invoices.length > 0 && <Link href={`/b/${businessId}/sales/invoices?customerId=${customerId}`} className="text-xs font-medium text-primary hover:underline">View all</Link>}</div>{invoices.length ? <div className="overflow-x-auto"><table className="data-table min-w-table-lg"><thead><tr><th>Invoice</th><th>Date</th><th className="text-right!">Total</th><th className="text-right!">Balance</th><th>Status</th></tr></thead><tbody>{invoices.slice(0, 8).map((invoice) => <tr key={invoice.id}><td><Link href={`/b/${businessId}/sales/invoices/${invoice.id}`} className="tabular font-medium text-primary hover:underline">{invoice.invoiceNumber}</Link></td><td>{formatDate(invoice.invoiceDate)}</td><td className="money text-right">{formatMoney(invoice.totalMinor, invoice.currencyCode, invoice.currencyMinorUnit)}</td><td className="money text-right">{invoice.documentStatus === "posted" ? formatMoney(invoice.balanceMinor, invoice.currencyCode, invoice.currencyMinorUnit) : "—"}</td><td><div className="flex gap-1.5"><DocumentStatusBadge status={invoice.documentStatus} />{invoice.paymentStatus && <PaymentStatusBadge status={invoice.paymentStatus} />}</div></td></tr>)}</tbody></table></div> : <div className="p-8 text-center"><p className="font-medium">No invoices for this customer</p><p className="mt-1 text-sm text-muted-foreground">Create an invoice to begin the account history.</p></div>}</section>
    </div>
    {canViewProjects && <section className="data-panel mt-5">
      <div className="flex min-h-12 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2"><h2 className="font-semibold">Projects</h2><Button press permission="create" permissionModule="projects" asChild size="sm" variant="secondary"><Link href={`/b/${businessId}/projects/new?customerId=${customerId}`}><FolderKanban className="size-4" /> New Project</Link></Button></div>
      {projects.length ? <div className="overflow-x-auto"><table className="data-table min-w-table-lg"><thead><tr><th>Project</th><th>Role</th><th>Status</th><th className="text-right!">Revenue</th><th className="text-right!">Cost</th><th className="text-right!">Profit</th></tr></thead><tbody>{projects.map((project) => <tr key={project.id}><td><Link href={`/b/${businessId}/projects/${project.id}`} className="font-medium text-primary hover:underline"><span className="tabular text-muted-foreground">{project.code}</span> · {project.name}</Link></td><td><ProjectCustomerRoleBadge role={project.customerRole ?? (project.customerId === customerId ? "primary_client" : "co_client")} /></td><td><ProjectStatusBadge status={project.status} /></td><td className="money text-right">{formatMoney(project.revenueMinor, currency)}</td><td className="money text-right">{formatMoney(project.costMinor, currency)}</td><td className="money text-right font-medium">{formatMoney(project.profitMinor, currency)}</td></tr>)}</tbody></table></div> : <div className="p-8 text-center"><FolderKanban className="mx-auto mb-2 size-6 text-muted-foreground" /><p className="font-medium">No Projects for this customer</p><p className="mt-1 text-sm text-muted-foreground">Create one to connect commercial documents and actual profitability.</p></div>}
    </section>}
    <section className="data-panel mt-5"><div className="flex h-12 items-center justify-between border-b border-border px-4"><h2 className="font-semibold">Recent Receipts</h2>{receipts.length > 0 && <Link href={`/b/${businessId}/sales/receipts?q=${encodeURIComponent(customer.name)}`} className="text-xs font-medium text-primary hover:underline">View all</Link>}</div>{receipts.length ? <div className="overflow-x-auto"><table className="data-table min-w-table-md"><thead><tr><th>Receipt</th><th>Date</th><th>Invoice</th><th>Reference</th><th className="text-right!">Amount</th></tr></thead><tbody>{receipts.slice(0, 8).map((receipt) => <tr key={receipt.id}><td><Link href={`/b/${businessId}/sales/receipts/${receipt.id}`} className="tabular font-medium text-primary hover:underline">{receipt.receipt_number}</Link></td><td>{formatDate(receipt.date)}</td><td>{receipt.invoice_id ? <Link href={`/b/${businessId}/sales/invoices/${receipt.invoice_id}`} className="tabular text-primary hover:underline">{receipt.invoice_number}</Link> : <span className="text-muted-foreground">Unallocated</span>}</td><td className="text-muted-foreground">{receipt.reference || "—"}</td><td className="money text-right">{formatMoney(receipt.amount_minor, receipt.currency_code, receipt.currency_minor_unit)}</td></tr>)}</tbody></table></div> : <div className="p-7 text-center text-sm text-muted-foreground">No posted receipts yet.</div>}</section>
  </div>;
}

import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { NoticeToast } from "@/components/notice-toast";
import { StatusBadge } from "@/components/status-badge";
import { requireModule } from "@/core/permissions/require-module";
import { hasActionPermission } from "@/core/permissions/permissions";
import { formatDate, formatMoney } from "@/core/format";
import { TabNav } from "@/components/ui/tab-indicator";
import { ProjectFiles, ProjectNotes } from "@/modules/projects/project-collaboration";
import { getProject } from "@/modules/projects/project-service";
import { ProjectStatusBadge } from "@/modules/projects/project-status";
import { ProjectViewActions } from "@/modules/projects/project-view-actions";
import { getProjectOperationalView, type ProjectDocumentRow } from "@/modules/projects/project-view-service";
import { ProjectStakeholders } from "@/modules/projects/project-stakeholders";
import { listCustomers } from "@/modules/customers/customer-service";
import { Breadcrumbs } from "@/components/breadcrumbs";

const TABS = [
  ["overview", "Overview"],
  ["clients", "Clients & stakeholders"],
  ["sales", "Sales"],
  ["purchases", "Purchases"],
  ["activity", "Activity"],
  ["files", "Files"],
] as const;
type Tab = (typeof TABS)[number][0];

type DocumentKind = "sales/quotes" | "sales/orders" | "sales/invoices" | "sales/credit-notes" | "purchases/quotes" | "purchases/orders" | "purchases/invoices";

function Metric({ label, value, currency, emphasis = false }: { label: string; value: number | null; currency: string; emphasis?: boolean }) {
  return (
    <div className="bg-surface-raised px-4 py-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={`money mt-1 text-base ${emphasis ? "font-semibold" : "font-medium"}`}>{value === null ? "—" : formatMoney(value, currency)}</dd>
    </div>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="data-panel">
      <div className="border-b border-border px-4 py-3 text-sm font-semibold">{title}</div>
      {children}
    </div>
  );
}

function DocumentTable({ businessId, rows, kind, partyLabel }: { businessId: string; rows: ProjectDocumentRow[]; kind: DocumentKind; partyLabel: string }) {
  if (!rows.length) return <p className="py-6 text-center text-sm text-muted-foreground">None yet.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="data-table min-w-table-lg">
        <thead>
          <tr>
            <th>Number</th>
            <th>Date</th>
            <th>{partyLabel}</th>
            <th>Status</th>
            <th className="text-right!">Project amount (net)</th>
            <th className="text-right!">Document total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td><Link href={`/b/${businessId}/${kind}/${row.id}`} className="tabular font-medium text-primary hover:underline">{row.number}</Link></td>
              <td>{formatDate(row.date)}</td>
              <td>{row.party}</td>
              <td><StatusBadge status={row.status} /></td>
              <td className="money text-right">{formatMoney(row.foreignNetMinor, row.currencyCode)}</td>
              <td className="money text-right">{formatMoney(row.foreignTotalMinor, row.currencyCode)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SettlementTable({ businessId, rows, kind, currency }: { businessId: string; rows: { id: string; number: string; date: string; invoice_id: string; invoice_number: string; allocated_minor: number }[]; kind: "receipts" | "payments"; currency: string }) {
  const paymentPath = kind === "receipts" ? "sales/receipts" : "purchases/payments";
  const invoicePath = kind === "receipts" ? "sales/invoices" : "purchases/invoices";
  return (
    <div className="overflow-x-auto">
      <table className="data-table min-w-table-md">
        <thead>
          <tr>
            <th>{kind === "receipts" ? "Receipt" : "Payment"}</th>
            <th>Date</th>
            <th>Invoice</th>
            <th className="text-right!">Allocated</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={`${row.id}-${row.invoice_id}`}>
              <td><Link href={`/b/${businessId}/${paymentPath}/${row.id}`} className="tabular font-medium text-primary hover:underline">{row.number}</Link></td>
              <td>{formatDate(row.date)}</td>
              <td><Link href={`/b/${businessId}/${invoicePath}/${row.invoice_id}`} className="tabular text-primary hover:underline">{row.invoice_number}</Link></td>
              <td className="money text-right">{formatMoney(row.allocated_minor, currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function ProjectViewPage({ params, searchParams }: { params: Promise<{ businessId: string; projectId: string }>; searchParams: Promise<{ notice?: string; tab?: string }> }) {
  const { businessId, projectId } = await params;
  const { notice, tab: tabParam } = await searchParams;
  const { user, access } = await requireModule(businessId, "projects");
  // Sales and purchase documents are shown only to people who may view them.
  const canViewSales = hasActionPermission(businessId, user.id, "sales", "view");
  const canViewPurchases = hasActionPermission(businessId, user.id, "purchases", "view");
  const tabs = TABS.filter(([key]) => (key !== "sales" || canViewSales) && (key !== "purchases" || canViewPurchases));
  const tab: Tab = tabs.some(([key]) => key === tabParam) ? (tabParam as Tab) : "overview";
  const project = getProject(businessId, user.id, projectId);
  if (!project) notFound();
  const operational = getProjectOperationalView(businessId, user.id, projectId);
  const currency = access.business.currency;
  const projectHref = `/b/${businessId}/projects/${projectId}`;
  const visibleActivity = operational.activity.filter((event) => (!event.href?.startsWith("/sales/") || canViewSales) && (!event.href?.startsWith("/purchases/") || canViewPurchases));

  return (
    <div className="page-container">
      <NoticeToast message={notice} />
      <Breadcrumbs businessId={businessId} items={[{ label: "Projects", href: `/b/${businessId}/projects` }, { label: project.name }]} />
      <div className="mb-5 flex flex-col justify-between gap-4 lg:flex-row lg:items-start">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="tabular text-sm font-semibold text-primary">{project.code}</span>
            <ProjectStatusBadge status={project.status} />
          </div>
          <h1 className="page-title mt-1">{project.name}</h1>
          {project.customerId && (
            <p className="mt-2 text-sm text-muted-foreground">
              <Link href={`/b/${businessId}/customers/${project.customerId}`} className="font-medium text-foreground hover:text-primary hover:underline">
                {project.customerName}
              </Link>
            </p>
          )}
        </div>
        <ProjectViewActions businessId={businessId} projectId={projectId} />
      </div>

      <TabNav
        className="mb-5"
        ariaLabel="Project sections"
        active={tab}
        items={tabs.map(([key, label]) => ({ key, label, href: key === "overview" ? projectHref : `${projectHref}?tab=${key}` }))}
      />

      {tab === "overview" && (
        <section aria-label="Overview" className="space-y-5">
          <dl aria-label="Project financial actuals" className="grid gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
            <Metric label="Revenue" value={project.revenueMinor} currency={currency} />
            <Metric label="Costs" value={project.costMinor} currency={currency} />
            <Metric label="Gross profit" value={project.profitMinor} currency={currency} emphasis />
            <div className="bg-surface-raised px-4 py-3">
              <dt className="text-xs text-muted-foreground">Margin</dt>
              <dd className="money mt-1 text-base font-semibold">{project.marginPercent === null ? "—" : `${project.marginPercent.toFixed(1)}%`}</dd>
            </div>
          </dl>
          <dl aria-label="Project operational metrics" className="grid gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
            <Metric label="Quoted (net)" value={operational.metrics.quotedMinor} currency={currency} />
            <Metric label="Ordered (net)" value={operational.metrics.orderedMinor} currency={currency} />
            <Metric label="Invoiced (net)" value={operational.metrics.invoicedMinor} currency={currency} />
            <Metric label="Collected" value={operational.metrics.collectedMinor} currency={currency} />
            <Metric label="Outstanding" value={operational.metrics.outstandingMinor} currency={currency} />
            <Metric label="PO committed (net)" value={operational.metrics.committedMinor} currency={currency} />
            <Metric label="Purchased (net)" value={operational.metrics.purchasedMinor} currency={currency} />
            <Metric label="Paid" value={operational.metrics.paidMinor} currency={currency} />
          </dl>
          <div className="grid gap-5 lg:grid-cols-2">
            <section className="rounded-lg border border-border bg-surface-raised p-5">
              <h2 className="text-base font-semibold">Budget against actual</h2>
              <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
                <div className="rounded-md bg-surface px-3 py-3">
                  <dt className="text-xs text-muted-foreground">Revenue budget</dt>
                  <dd className="money mt-1 font-semibold">{project.budgetRevenueMinor === null ? "Not set" : formatMoney(project.budgetRevenueMinor, currency)}</dd>
                  <p className="money mt-1 text-xs text-muted-foreground">Remaining {project.budgetRevenueMinor === null ? "—" : formatMoney(project.budgetRevenueMinor - project.revenueMinor, currency)}</p>
                </div>
                <div className="rounded-md bg-surface px-3 py-3">
                  <dt className="text-xs text-muted-foreground">Cost budget</dt>
                  <dd className="money mt-1 font-semibold">{project.budgetCostMinor === null ? "Not set" : formatMoney(project.budgetCostMinor, currency)}</dd>
                  <p className="money mt-1 text-xs text-muted-foreground">Remaining {project.budgetCostMinor === null ? "—" : formatMoney(project.budgetCostMinor - project.costMinor, currency)}</p>
                </div>
              </dl>
            </section>
            <section className="rounded-lg border border-border bg-surface-raised p-5">
              <h2 className="text-base font-semibold">Project details</h2>
              <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs text-muted-foreground">Start date</dt>
                  <dd className="mt-1">{project.startDate ? formatDate(project.startDate) : "—"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Target end date</dt>
                  <dd className="mt-1">{project.targetEndDate ? formatDate(project.targetEndDate) : "—"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Manager</dt>
                  <dd className="mt-1">{project.managerName || "—"}</dd>
                </div>
                {project.description && (
                  <div className="sm:col-span-2">
                    <dt className="text-xs text-muted-foreground">Description</dt>
                    <dd className="mt-1 whitespace-pre-wrap leading-6">{project.description}</dd>
                  </div>
                )}
              </dl>
            </section>
          </div>
        </section>
      )}

      {tab === "clients" && (
        <ProjectStakeholders
          businessId={businessId}
          projectId={projectId}
          currency={currency}
          customers={operational.projectCustomers}
          allCustomers={listCustomers(businessId, user.id).map(({ id, name }) => ({ id, name }))}
        />
      )}

      {tab === "sales" && (
        <section aria-label="Sales" className="space-y-4">
          <Panel title="Sales quotes"><DocumentTable businessId={businessId} rows={operational.salesQuotes} kind="sales/quotes" partyLabel="Customer" /></Panel>
          <Panel title="Sales orders"><DocumentTable businessId={businessId} rows={operational.salesOrders} kind="sales/orders" partyLabel="Customer" /></Panel>
          <Panel title="Sales invoices"><DocumentTable businessId={businessId} rows={operational.salesInvoices} kind="sales/invoices" partyLabel="Customer" /></Panel>
          <Panel title="Sales credit notes"><DocumentTable businessId={businessId} rows={operational.creditNotes} kind="sales/credit-notes" partyLabel="Customer" /></Panel>
          {operational.receipts.length > 0 && (
            <Panel title="Receipts"><SettlementTable businessId={businessId} rows={operational.receipts} kind="receipts" currency={currency} /></Panel>
          )}
        </section>
      )}

      {tab === "purchases" && (
        <section aria-label="Purchases" className="space-y-4">
          <Panel title="Purchase quotes"><DocumentTable businessId={businessId} rows={operational.purchaseQuotes} kind="purchases/quotes" partyLabel="Supplier" /></Panel>
          <Panel title="Purchase orders"><DocumentTable businessId={businessId} rows={operational.purchaseOrders} kind="purchases/orders" partyLabel="Supplier" /></Panel>
          <Panel title="Purchase invoices"><DocumentTable businessId={businessId} rows={operational.purchaseInvoices} kind="purchases/invoices" partyLabel="Supplier" /></Panel>
          {operational.payments.length > 0 && (
            <Panel title="Supplier payments"><SettlementTable businessId={businessId} rows={operational.payments} kind="payments" currency={currency} /></Panel>
          )}
        </section>
      )}

      {tab === "activity" && (
        <section aria-label="Activity" className="grid gap-5 lg:grid-cols-[1fr_0.9fr]">
          <div className="data-panel divide-y divide-border">
            {visibleActivity.length ? (
              visibleActivity.map((event) => (
                <div key={event.id} className="flex items-start justify-between gap-4 px-4 py-3">
                  <div>
                    <p className="text-sm font-medium">
                      {event.href ? <Link href={`/b/${businessId}${event.href}`} className="hover:text-primary hover:underline">{event.label}</Link> : event.label}
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{formatDate(event.at)}</p>
                  </div>
                  {event.amountMinor !== null && <span className="money text-sm font-medium">{formatMoney(event.amountMinor, currency)}</span>}
                </div>
              ))
            ) : (
              <p className="px-4 py-6 text-sm text-muted-foreground">No activity yet.</p>
            )}
          </div>
          <section className="rounded-lg border border-border bg-surface-raised p-4">
            <h2 className="text-sm font-semibold">Notes</h2>
            <div className="mt-3">
              <ProjectNotes businessId={businessId} projectId={projectId} notes={operational.notes} />
            </div>
          </section>
        </section>
      )}

      {tab === "files" && (
        <section aria-label="Files" className="rounded-lg border border-border bg-surface-raised p-4">
          <ProjectFiles businessId={businessId} projectId={projectId} attachments={operational.attachments} />
        </section>
      )}
    </div>
  );
}

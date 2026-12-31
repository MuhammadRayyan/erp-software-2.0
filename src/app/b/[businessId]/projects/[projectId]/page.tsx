import { shownNumber } from "@/lib/document-name";
import { DetourLink } from "@/components/detour-link";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { StatusBadge } from "@/components/status-badge";
import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { hasActionPermission } from "@/core/permissions/permissions";
import { formatDate, formatMoney } from "@/core/format";
import { TabNav } from "@/components/ui/tab-indicator";
import { ProjectFiles, ProjectNotes } from "@/modules/projects/project-collaboration";
import { getProject } from "@/modules/projects/project-service";
import { ProjectStatusBadge } from "@/modules/projects/project-status";
import { ProjectMenu } from "@/modules/projects/project-menu";
import type { ProjectSettlementRow } from "@/modules/projects/project-figures";
import { getProjectOperationalView, listProjectOtherResults, PROJECT_OTHER_LIMIT, type ProjectDocumentRow } from "@/modules/projects/project-view-service";
import { journalSourceLabel } from "@/modules/accounting/journal-source";
import { openableLinks } from "@/modules/accounting/services/source-links";
import { Button } from "@/components/ui/button";
import { Pencil } from "lucide-react";
import { ProjectStakeholders } from "@/modules/projects/project-stakeholders";
import { listCustomers } from "@/modules/customers/customer-service";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { CardCustomization, CardCustomizeMenu } from "@/components/card-customization";
import { buildProjectSummaryCards } from "@/modules/projects/project-summary";
import { ProjectSummaryCards } from "@/modules/projects/project-summary-cards";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";

const TABS = [
  ["overview", "Overview"],
  ["clients", "Clients & stakeholders"],
  ["sales", "Sales"],
  ["purchases", "Purchases"],
  ["activity", "Activity"],
  ["files", "Files"],
] as const;
type Tab = (typeof TABS)[number][0];

type DocumentKind = "sales/quotes" | "sales/orders" | "sales/invoices" | "sales/credit-notes" | "purchases/quotes" | "purchases/orders" | "purchases/invoices" | "purchases/debit-notes";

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
              <td><Link href={`/b/${businessId}/${kind}/${row.id}`} className="tabular font-medium text-primary hover:underline">{shownNumber(row.number)}</Link></td>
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

function SettlementTable({ businessId, rows, side, currency }: { businessId: string; rows: ProjectSettlementRow[]; side: "sales" | "purchases"; currency: string }) {
  const paths = side === "sales"
    ? { payment: "sales/receipts", refund: "sales/refunds", note: "sales/credit-notes", invoice: "sales/invoices" }
    : { payment: "purchases/payments", refund: "purchases/refunds", note: "purchases/debit-notes", invoice: "purchases/invoices" };
  return (
    <div className="overflow-x-auto">
      <table className="data-table min-w-table-md">
        <thead>
          <tr>
            <th>Number</th>
            <th>Date</th>
            <th>For</th>
            <th className="text-right!">Amount</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={`${row.kind}-${row.id}-${row.against.id}`}>
              <td><Link href={`/b/${businessId}/${paths[row.kind]}/${row.id}`} className="tabular font-medium text-primary hover:underline">{shownNumber(row.number)}</Link></td>
              <td>{formatDate(row.date)}</td>
              <td><Link href={`/b/${businessId}/${paths[row.against.kind]}/${row.against.id}`} className="tabular text-primary hover:underline">{row.against.number}</Link></td>
              <td className="money text-right">{formatMoney(row.allocated_minor, currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const settlementTitle = (title: string, rows: readonly ProjectSettlementRow[]) => (rows.some((row) => row.kind === "refund") ? `${title} and refunds` : title);

/** Said without naming them: somebody else's entries. */
const LEFT_OUT = "Some entries are not shown, because you don't have the right to view them.";

/** Income or costs that are on none of the documents listed on the tab. */
function OtherResults({ title, results: { rows, leftOut }, links, currency }: { title: string; results: ReturnType<typeof listProjectOtherResults>; links: ReturnType<typeof openableLinks>; currency: string }) {
  const note = leftOut && <p className="px-4 py-3 text-sm text-muted-foreground">{LEFT_OUT}</p>;
  if (!rows.length) return note ? <Panel title={title}>{note}</Panel> : null;
  return (
    <Panel title={rows.length === PROJECT_OTHER_LIMIT ? `${title} (latest ${PROJECT_OTHER_LIMIT})` : title}>
      <div className="overflow-x-auto">
        <table className="data-table min-w-table-lg">
          <thead>
            <tr>
              <th>Number</th>
              <th>Date</th>
              <th>Type</th>
              <th>Account</th>
              <th>Description</th>
              <th className="text-right!">Amount</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const href = links.source(row.sourceType, row.sourceId);
              return (
                <tr key={`${row.sourceType}-${row.sourceId}`}>
                  <td>{href ? <Link href={href} className="tabular font-medium text-primary hover:underline">{shownNumber(row.number)}</Link> : <span className="tabular font-medium">{row.number}</span>}</td>
                  <td>{formatDate(row.date)}</td>
                  <td>{journalSourceLabel(row.sourceType)}</td>
                  <td>{row.accountNames.replaceAll(",", ", ")}</td>
                  <td className="max-w-80 truncate">{row.description}</td>
                  <td className="money text-right">{formatMoney(row.amountMinor, currency)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {note}
    </Panel>
  );
}

export default async function ProjectViewPage({ params, searchParams }: { params: Promise<{ businessId: string; projectId: string }>; searchParams: Promise<{ tab?: string }> }) {
  const { businessId, projectId } = await params;
  const { tab: tabParam } = await searchParams;
  const { user, access } = await requireModule(businessId, "projects");
  // Sales and purchase documents are shown only to people who may view them.
  const canViewSales = hasActionPermission(businessId, user.id, "sales", "view");
  const canViewPurchases = hasActionPermission(businessId, user.id, "purchases", "view");
  const canViewReports = hasActionPermission(businessId, user.id, "financials", "view");
  const tabs = TABS.filter(([key]) => (key !== "sales" || canViewSales) && (key !== "purchases" || canViewPurchases));
  const tab: Tab = tabs.some(([key]) => key === tabParam) ? (tabParam as Tab) : "overview";
  const project = getProject(businessId, user.id, projectId);
  if (!project) notFound();
  const operational = getProjectOperationalView(businessId, user.id, projectId);
  const currency = access.business.currency;
  const projectHref = `/b/${businessId}/projects/${projectId}`;
  const summaryCards = buildProjectSummaryCards(
    { incomeMinor: project.revenueMinor, expensesMinor: project.costMinor, marginPercent: project.marginPercent, ...operational.metrics },
    { canViewSales, canViewPurchases },
  );
  const links = openableLinks(businessId, user.id);
  const otherResults = (side: "income" | "expense") => listProjectOtherResults(businessId, user.id, projectId, side);
  // What the tabs list, newest first; other income and costs go with the tab they are on.
  const otherActivity = tab !== "activity" ? [] : [...(canViewSales ? [otherResults("income")] : []), ...(canViewPurchases ? [otherResults("expense")] : [])];
  const visibleActivity = tab !== "activity" ? [] : [
    ...operational.activity
      .filter((event) => (!event.href?.startsWith("/sales/") || canViewSales) && (!event.href?.startsWith("/purchases/") || canViewPurchases))
      .map((event) => ({ ...event, href: event.href && `/b/${businessId}${event.href}` })),
    ...otherActivity.flatMap(({ rows }) => rows)
      .map((row) => ({ id: `${row.sourceType}-${row.sourceId}-${row.accountNames}`, at: row.date, label: `${journalSourceLabel(row.sourceType)} ${row.number}`, amountMinor: row.amountMinor, href: links.source(row.sourceType, row.sourceId) })),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 30);

  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Projects", href: `/b/${businessId}/projects` }, { label: project.name }]} />
      <PageHeader
        stacked
        title={project.name}
        eyebrow={
          <>
            <span className="tabular text-sm font-semibold text-primary">{project.code}</span>
            <ProjectStatusBadge status={project.status} />
          </>
        }
        meta={
          project.customerId ? (
            <p className="mt-2 text-sm text-muted-foreground">
              <DetourLink href={`/b/${businessId}/customers/${project.customerId}`} className="font-medium text-foreground hover:text-primary hover:underline">
                {project.customerName}
              </DetourLink>
            </p>
          ) : undefined
        }
      >
        <Button press permission="edit" asChild variant="secondary"><DetourLink back="pass" href={`${projectHref}/edit`}><Pencil className="size-4" /> Edit</DetourLink></Button>
        <ProjectMenu businessId={businessId} project={{ id: projectId, code: project.code, name: project.name, status: project.status }} onPage />
      </PageHeader>

      <TabNav
        className="mb-5"
        ariaLabel="Project sections"
        active={tab}
        items={tabs.map(([key, label]) => ({ key, label, href: key === "overview" ? projectHref : `${projectHref}?tab=${key}` }))}
      />

      {tab === "overview" && (
        <section aria-label="Overview" className="space-y-5">
          <CardCustomization
            businessId={businessId}
            cardsKey="project-cards"
            cards={summaryCards.map(({ id, label, hidden }) => ({ id, label, hidden }))}
            cardSnapshot={decodeColumnSnapshots(listPreferences(businessId, user.id))["project-cards"]}
          >
            <div className="flex justify-end"><CardCustomizeMenu /></div>
            <ProjectSummaryCards cards={summaryCards} currency={currency} opens={canViewReports ? { businessId, projectId } : undefined} />
          </CardCustomization>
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
          customers={canViewSales ? operational.projectCustomers : operational.projectCustomers.map((c) => ({ ...c, invoicedMinor: 0, collectedMinor: 0, outstandingMinor: 0 }))}
          showAmounts={canViewSales}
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
            <Panel title={settlementTitle("Receipts", operational.receipts)}><SettlementTable businessId={businessId} rows={operational.receipts} side="sales" currency={currency} /></Panel>
          )}
          <OtherResults title="Other income" results={otherResults("income")} links={links} currency={currency} />
        </section>
      )}

      {tab === "purchases" && (
        <section aria-label="Purchases" className="space-y-4">
          <Panel title="Purchase quotes"><DocumentTable businessId={businessId} rows={operational.purchaseQuotes} kind="purchases/quotes" partyLabel="Supplier" /></Panel>
          <Panel title="Purchase orders"><DocumentTable businessId={businessId} rows={operational.purchaseOrders} kind="purchases/orders" partyLabel="Supplier" /></Panel>
          <Panel title="Purchase invoices"><DocumentTable businessId={businessId} rows={operational.purchaseInvoices} kind="purchases/invoices" partyLabel="Supplier" /></Panel>
          <Panel title="Debit notes"><DocumentTable businessId={businessId} rows={operational.debitNotes} kind="purchases/debit-notes" partyLabel="Supplier" /></Panel>
          {operational.payments.length > 0 && (
            <Panel title={settlementTitle("Payments", operational.payments)}><SettlementTable businessId={businessId} rows={operational.payments} side="purchases" currency={currency} /></Panel>
          )}
          <OtherResults title="Other costs" results={otherResults("expense")} links={links} currency={currency} />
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
                      {event.href ? <Link href={event.href} className="hover:text-primary hover:underline">{event.label}</Link> : event.label}
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{formatDate(event.at)}</p>
                  </div>
                  {event.amountMinor !== null && <span className="money text-sm font-medium">{formatMoney(event.amountMinor, currency)}</span>}
                </div>
              ))
            ) : (
              <p className="px-4 py-6 text-sm text-muted-foreground">No activity yet.</p>
            )}
            {otherActivity.some(({ leftOut }) => leftOut) && <p className="px-4 py-3 text-sm text-muted-foreground">{LEFT_OUT}</p>}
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

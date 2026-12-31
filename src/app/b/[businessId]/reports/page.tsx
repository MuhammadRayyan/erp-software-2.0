import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { ArrowDownToLine, ArrowLeftRight, ArrowRight, ArrowUpFromLine, BookmarkCheck, BookOpenText, ContactRound, FileInput, FolderKanban, Landmark, ListChecks, PackageSearch, Percent, Scale, ScrollText, TrendingUp, Truck, UsersRound } from "lucide-react";
import { mayOpen } from "@/core/permissions/module-access";
import { requireModule } from "@/core/permissions/require-module";
import { keepsStock } from "@/modules/inventory/stock-use";
import { buildSavedReportHref, listSavedReports } from "@/modules/reports/saved-report-service";

const groups = [
  {
    title: "Financial statements",
    reports: [
      { title: "Profit & loss", path: "/reports/profit-loss", icon: ScrollText },
      { title: "Balance sheet", path: "/reports/balance-sheet", icon: Landmark },
      { title: "Cash flow statement", path: "/reports/cash-flow-statement", icon: ArrowLeftRight },
      { title: "Cash flow forecast", path: "/reports/cash-flow-forecast", icon: TrendingUp },
    ],
  },
  {
    title: "Accounting",
    reports: [
      { title: "General ledger", path: "/reports/general-ledger", icon: BookOpenText },
      { title: "Trial balance", path: "/reports/trial-balance", icon: Scale },
    ],
  },
  {
    title: "Sales and purchases",
    reports: [
      { title: "Sales by customer", path: "/reports/sales-by-customer", icon: UsersRound },
      { title: "Sales by item", path: "/reports/sales-by-item", icon: PackageSearch },
      { title: "Purchases by supplier", path: "/reports/purchases-by-supplier", icon: Truck },
    ],
  },
  {
    title: "Projects",
    reports: [
      { title: "Project profitability", path: "/reports/project-profitability", icon: FolderKanban },
    ],
  },
  {
    title: "Receivables",
    reports: [
      { title: "Customer statement", path: "/reports/customer-statement", icon: ContactRound },
      { title: "Accounts receivable", path: "/reports/accounts-receivable", icon: UsersRound },
    ],
  },
  {
    title: "Payables",
    reports: [
      { title: "Accounts payable", path: "/reports/accounts-payable", icon: FileInput },
      { title: "Supplier statement", path: "/reports/supplier-statement", icon: Truck },
    ],
  },
];

const inventoryGroup = {
  title: "Inventory",
  reports: [
    { title: "Stock on hand", path: "/reports/stock-on-hand", icon: PackageSearch },
    { title: "Inventory movement", path: "/reports/inventory-movement", icon: ScrollText },
    { title: "Items to receive", path: "/reports/items-to-receive", icon: ArrowDownToLine },
    { title: "Items to deliver", path: "/reports/items-to-deliver", icon: ArrowUpFromLine },
  ],
};

const bankingGroup = {
  title: "Banking",
  reports: [
    { title: "Bank transactions", path: "/reports/bank-transactions", icon: Landmark },
    { title: "Reconciliation summary", path: "/reports/reconciliation-summary", icon: ListChecks },
  ],
};

const taxGroup = {
  title: "Tax",
  reports: [
    { title: "VAT return", path: "/tax/vat", icon: Percent },
    { title: "VAT transaction detail", path: "/reports/vat-transactions", icon: ScrollText },
  ],
};

export default async function ReportsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "any-report");
  const savedViews = listSavedReports(businessId, user.id);
  const visibleGroups = [
    ...groups.filter((g) => g.title !== "Projects" || access.modules.includes("projects")),
    taxGroup,
    bankingGroup,
    ...(keepsStock(businessId, user.id) ? [inventoryGroup] : []),
  ].map((group) => ({ ...group, reports: group.reports.filter((report) => mayOpen(access.capabilities, `/b/${businessId}${report.path}`)) })).filter((group) => group.reports.length > 0);
  return (
    <div className="page-container">
      <PageHeader title="Reports" />
      <div className="space-y-6">
        {savedViews.length > 0 && (
          <section>
            <h2 className="mb-2 text-xs font-semibold tracking-[0.1em] text-muted-foreground uppercase">Saved views</h2>
            <div className="data-panel divide-y divide-border">
              {savedViews.map((view) => (
                <Link
                  key={view.id}
                  href={buildSavedReportHref(businessId, view)}
                  className="group flex min-h-16 items-center gap-4 px-4 py-3 hover:bg-surface-muted"
                >
                  <span className="grid size-9 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">
                    <BookmarkCheck className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{view.name}</span>
                    <span className="ml-2 text-xs uppercase text-muted-foreground">{view.reportType.replaceAll("_", " ")}</span>
                    {view.description && <span className="mt-0.5 block text-sm text-muted-foreground">{view.description}</span>}
                  </span>
                  <ArrowRight className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                </Link>
              ))}
            </div>
          </section>
        )}
        {visibleGroups.map((group) => <section key={group.title}><h2 className="mb-2 text-xs font-semibold tracking-[0.1em] text-muted-foreground uppercase">{group.title}</h2><div className="data-panel divide-y divide-border">{group.reports.map((report) => <Link key={report.path} href={`/b/${businessId}${report.path}`} className="group flex min-h-14 items-center gap-4 px-4 py-3 hover:bg-surface-muted"><span className="grid size-9 shrink-0 place-items-center rounded-md bg-accent text-accent-foreground"><report.icon className="size-4" /></span><span className="min-w-0 flex-1 font-medium">{report.title}</span><ArrowRight className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" /></Link>)}</div></section>)}
      </div>
    </div>
  );
}

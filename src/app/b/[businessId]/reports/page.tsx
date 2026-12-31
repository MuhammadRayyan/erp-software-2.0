import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import {
  ArrowDownToLine, ArrowLeftRight, ArrowUpFromLine, BookOpenText, ContactRound, FileInput, FolderKanban, Landmark, PackageSearch, Scale,
  ScrollText, TrendingUp, Truck, UsersRound, type LucideIcon,
} from "lucide-react";
import { mayOpen } from "@/core/permissions/module-access";
import { requireModule } from "@/core/permissions/require-module";
import { keepsStock } from "@/modules/inventory/stock-use";
import { REPORT_GROUPS } from "@/modules/reports/report-list";
import { reportStartPeriod } from "@/modules/reports/report-start";

export const metadata = { title: "Reports" };

const ICONS: Record<string, LucideIcon> = {
  "/reports/profit-loss": ScrollText,
  "/reports/accounts-receivable": UsersRound,
  "/reports/accounts-payable": FileInput,
  "/reports/sales-by-customer": UsersRound,
  "/reports/sales-by-item": PackageSearch,
  "/reports/purchases-by-supplier": Truck,
  "/reports/project-profitability": FolderKanban,
  "/reports/bank-transactions": Landmark,
  "/reports/cash-flow-statement": ArrowLeftRight,
  "/reports/cash-flow-forecast": TrendingUp,
  "/reports/customer-statement": ContactRound,
  "/reports/supplier-statement": Truck,
  "/reports/balance-sheet": Landmark,
  "/reports/trial-balance": Scale,
  "/reports/general-ledger": BookOpenText,
  "/reports/vat-transactions": ScrollText,
  "/reports/stock-on-hand": PackageSearch,
  "/reports/inventory-movement": ScrollText,
  "/reports/items-to-receive": ArrowDownToLine,
  "/reports/items-to-deliver": ArrowUpFromLine,
};

export default async function ReportsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "any-report");
  const groups = REPORT_GROUPS.filter((group) => !group.stock || keepsStock(businessId, user.id))
    .map((group) => ({ ...group, reports: group.reports.filter(({ path }) => mayOpen(access.capabilities, `/b/${businessId}${path}`) && (path !== "/reports/project-profitability" || access.modules.includes("projects"))) }))
    .filter((group) => group.reports.length > 0);
  const period = new URLSearchParams(reportStartPeriod(businessId, user.id, access.business.financialYearStartMonth));
  return (
    <div className="page-container">
      <PageHeader title="Reports" />
      <div className="gap-6 lg:columns-2">
        {groups.map((group) => (
          <section key={group.title} className="mb-6 break-inside-avoid">
            <h2 className="mb-2 text-sm font-semibold">{group.title}</h2>
            <div className="data-panel divide-y divide-border">
              {group.reports.map((report) => {
                const Icon = ICONS[report.path];
                return (
                  <Link key={report.path} href={`/b/${businessId}${report.path}${report.period ? `?${period}` : ""}`} className="flex min-h-12 items-center gap-3 px-4 py-2 font-medium hover:bg-surface-muted">
                    <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden /> {report.title}
                  </Link>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

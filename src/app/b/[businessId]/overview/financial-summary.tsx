import type { ReactNode } from "react";
import Link from "@/components/ui/link";
import { LaterEntries } from "@/components/reports/report-notes";
import { countLaterEntries } from "@/modules/reports/later-entries";
import { getOverviewSummary } from "@/modules/reports/report-service";
import {
  summaryLinkHref,
  type SummaryGroup,
  type SummaryLink,
  type SummarySection,
} from "@/modules/reports/overview-summary";
import { formatDate, formatMoney } from "@/core/format";
import { cn } from "@/lib/cn";

const DATE_FORMAT: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" };

type Hrefs = (link: SummaryLink) => string;

function Amount({ value, currency }: { value: number; currency: string }) {
  return value === 0 ? <span className="text-muted-foreground">—</span> : <>{formatMoney(value, currency)}</>;
}

function AmountRow({ label, value, href, currency, indent }: { label: string; value: number; href: string; currency: string; indent?: boolean }) {
  return (
    <Link
      href={href}
      className={cn("group -mx-2 flex justify-between gap-3 rounded px-2 py-1.5 text-[13px] transition-colors hover:bg-surface-muted/80", indent && "pl-6")}
    >
      <span className="text-muted-foreground transition-colors group-hover:text-primary">{label}</span>
      <span className="font-medium tabular-nums transition-colors group-hover:text-primary"><Amount value={value} currency={currency} /></span>
    </Link>
  );
}

function TotalRow({ label, value, href, currency, strong }: { label: string; value: number; href: string; currency: string; strong?: boolean }) {
  return (
    <div className={strong ? "mt-2 border-t-2 border-border pt-1" : "mt-1 border-t border-border/50"}>
      <Link
        href={href}
        className={cn(
          "-mx-2 flex justify-between gap-3 rounded px-2 py-1.5 font-semibold transition-colors hover:bg-surface-muted/80 hover:text-primary",
          strong ? "text-sm" : "text-[13px]",
        )}
      >
        <span>{label}</span>
        <span className="tabular-nums">{formatMoney(value, currency)}</span>
      </Link>
    </div>
  );
}

function Group({ group, hrefs, currency, flat }: { group: SummaryGroup; hrefs: Hrefs; currency: string; flat: boolean }) {
  // A sub-heading only where it adds something: not over a single account, nor
  // when the group is the whole section (Equity), nor over a line of its own.
  if (flat || group.standalone || group.lines.length === 1) {
    return group.lines.map((line) => (
      <AmountRow key={line.key} label={line.name} value={line.amountMinor} href={hrefs(line.link)} currency={currency} />
    ));
  }
  return (
    <div>
      <div className="flex justify-between gap-3 py-1.5 text-[13px] font-medium text-foreground">
        <span>{group.label}</span>
        <span className="tabular-nums text-muted-foreground"><Amount value={group.totalMinor} currency={currency} /></span>
      </div>
      {group.lines.map((line) => (
        <AmountRow key={line.key} label={line.name} value={line.amountMinor} href={hrefs(line.link)} currency={currency} indent />
      ))}
    </div>
  );
}

function Section({ section, title, reportHref, hrefs, currency }: { section: SummarySection; title: string; reportHref: string; hrefs: Hrefs; currency: string }) {
  return (
    <div className="mb-6 last:mb-0">
      <h3 className="mb-2 border-b border-border pb-1.5 text-sm font-semibold tracking-tight text-foreground">
        <Link href={reportHref} className="transition-colors hover:text-primary">{title}</Link>
      </h3>
      <div className="space-y-0.5">
        {section.groups.map((group) => (
          <Group key={group.key} group={group} hrefs={hrefs} currency={currency} flat={section.groups.filter((entry) => !entry.standalone).length <= 1} />
        ))}
        <TotalRow label={`Total ${section.label.toLowerCase()}`} value={section.totalMinor} href={reportHref} currency={currency} />
      </div>
    </div>
  );
}

function SummaryCard({ title, caption, children }: { title: string; caption: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-border bg-surface p-5 shadow-sm">
      <div className="mb-5 flex items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">{title}</h2>
        <span className="text-xs text-muted-foreground">{caption}</span>
      </div>
      {children}
    </section>
  );
}

/**
 * Balance sheet and profit and loss side by side, as Manager's Summary: every
 * account listed even at zero, and every amount opens the report behind it.
 */
export function FinancialSummary({
  businessId,
  userId,
  currency,
  from,
  to,
}: {
  businessId: string;
  userId: string;
  currency: string;
  from?: string;
  to?: string;
}) {
  const summary = getOverviewSummary(businessId, userId, { from, to });
  const hrefs: Hrefs = (link) => summaryLinkHref(businessId, link, { from: summary.from, to: summary.asOf });
  const balanceSheetHref = hrefs({ kind: "balance_sheet" });
  const profitLossHref = hrefs({ kind: "profit_loss" });
  const balanceSheetCaption = summary.to ? `As of ${formatDate(summary.to, DATE_FORMAT)}` : "As of today";
  const profitLossCaption = summary.from || summary.to
    ? `${summary.from ? formatDate(summary.from, DATE_FORMAT) : "Start"} – ${summary.to ? formatDate(summary.to, DATE_FORMAT) : "Today"}`
    : "All time";
  const section = (data: SummarySection, title: string, reportHref: string) => (
    <Section section={data} title={title} reportHref={reportHref} hrefs={hrefs} currency={currency} />
  );

  return (
    <div className="mt-6">
    <div className="grid gap-5 lg:grid-cols-2">
      <SummaryCard title="Balance sheet" caption={balanceSheetCaption}>
        {section(summary.assets, "Assets", balanceSheetHref)}
        {section(summary.liabilities, "Liabilities", balanceSheetHref)}
        {section(summary.equity, "Equity", balanceSheetHref)}
      </SummaryCard>
      <SummaryCard title="Profit & loss" caption={profitLossCaption}>
        {section(summary.income, "Income", profitLossHref)}
        {summary.costOfSales && (
          <>
            {section(summary.costOfSales, "Less: Cost of sales", profitLossHref)}
            <div className="mb-6">
              <TotalRow label="Gross profit" value={summary.grossProfitMinor ?? 0} href={profitLossHref} currency={currency} strong />
            </div>
          </>
        )}
        {section(summary.expenses, "Less: Expenses", profitLossHref)}
        <TotalRow label="Net profit (loss)" value={summary.netProfitMinor} href={profitLossHref} currency={currency} strong />
      </SummaryCard>
    </div>
    <LaterEntries count={countLaterEntries(businessId, userId, "all", { dateFrom: from, dateTo: to })} />
    </div>
  );
}

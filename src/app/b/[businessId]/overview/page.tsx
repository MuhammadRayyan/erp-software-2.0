import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { notFound, redirect } from "next/navigation";
import { ArrowRight, Landmark, Mail, ShieldCheck } from "lucide-react";
import { StatusBadge } from "@/components/status-badge";
import { getPdcMaturitySummary } from "@/modules/banking/pdc-service";
import { chequeStatus } from "@/modules/banking/pdc-input";
import { listApprovalRequests } from "@/modules/approvals/approval-service";
import { approvalsEnabled } from "@/modules/approvals/approvals-switch";
import { requireUser } from "@/core/auth/session";
import { countLabel, formatDate, formatDateTime, formatMoney, getBusinessTodayIso } from "@/core/format";
import { getBusinessAccess, hasActionPermission } from "@/core/permissions/permissions";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import {
  getBankBalance,
  getMonthlyFinancialTrend,
  getReceivablesAgingSummary,
} from "@/modules/reports/report-service";
import { FinancialSummary } from "./financial-summary";
import { getOverviewInvoiceMetrics } from "@/modules/sales-invoices/invoice-service";
import { DocumentStatusBadge, PaymentStatusBadge } from "@/modules/sales-invoices/invoice-status";
import { listSentEmails } from "@/modules/email/email-service";
import { parseMailboxes } from "@/modules/email/email-driver";
import { KpiCards, type KpiCardData } from "./kpi-cards";
import { CardCustomization, CardCustomizeMenu, CardGate, CustomizableSection } from "@/components/card-customization";
import { getPayablesDueSummary } from "@/modules/purchase-invoices/purchase-invoice-service";
import { BANK_LINES_TO_CHECK } from "@/modules/banking/words";
import { getNextVatReturn, getUnreconciledStatementSummary } from "@/modules/reports/overview-metrics-service";
import { OverviewControls, type ServerDateRange } from "./overview-controls";
import { getCashFlowForecastOverview } from "@/modules/reports/cash-flow-forecast-service";
import type { OverviewChartsPayload } from "./overview-charts-panel";
import { OverviewTabsLayout } from "./overview-tabs-layout";
import { EmptyState } from "@/components/empty-state";
import { shownNumber } from "@/lib/document-name";
import { GetStarted } from "@/modules/onboarding/get-started";
import { getStartedFor, hasOpeningBalances, hasPostedAnything } from "@/modules/onboarding/setup-checklist-service";
import { getHiddenNavPaths } from "@/modules/preferences/nav-customization-service";
import { isNavPathVisible, resolveDefaultLandingPath } from "@/components/app-shell/nav-customization";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
/** KPI cards and sections whose figures depend on the selected period. */
const PERIOD_CARD_IDS = ["posted-sales"] as const;
const PERIOD_SECTION_IDS = ["financial-summary"] as const;

function decodeServerRange(preferences: Record<string, string>): ServerDateRange | undefined {
  const raw = preferences["overview.range"];
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    const record = parsed as Record<string, unknown>;
    const from = typeof record.from === "string" && (record.from === "" || DATE_PATTERN.test(record.from)) ? record.from : "";
    const to = typeof record.to === "string" && (record.to === "" || DATE_PATTERN.test(record.to)) ? record.to : "";
    if (!from && !to) return undefined;
    return { from, to };
  } catch {
    return undefined;
  }
}

export default async function OverviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ from?: string; to?: string; view?: string }>;
}) {
  const { businessId } = await params;
  const { from: rawFrom, to: rawTo, view: rawView } = await searchParams;
  const user = await requireUser();
  const access = getBusinessAccess(businessId, user.id);
  if (!access) notFound();

  const from = DATE_PATTERN.test(rawFrom ?? "") ? rawFrom : undefined;
  const to = DATE_PATTERN.test(rawTo ?? "") ? rawTo : undefined;
  const currency = access.business.currency;

  const canViewBanking = hasActionPermission(businessId, user.id, "banking", "view");
  const canViewSales = hasActionPermission(businessId, user.id, "sales", "view");
  const canViewReports = hasActionPermission(businessId, user.id, "reports", "view");
  const canViewPurchases = hasActionPermission(businessId, user.id, "purchases", "view");
  if (!canViewBanking && !canViewSales && !canViewReports && !canViewPurchases) {
    // Nothing on this page is for them: they start on the first page that is.
    redirect(`/b/${businessId}${resolveDefaultLandingPath([...getHiddenNavPaths(businessId, user.id), "/overview"], new Set(access.modules), access.features)}`);
  }
  const started = getStartedFor(businessId, user.id);
  // Seven zeros tell nobody anything: the figures come with the first posted document (or with the balances brought over).
  if (!hasPostedAnything(businessId, user.id) && (started || !hasOpeningBalances(businessId, user.id))) {
    return (
      <div className="page-container">
        <PageHeader title="Overview" />
        {started ? <GetStarted businessId={businessId} list={started} /> : <EmptyState title="No figures yet" />}
      </div>
    );
  }
  const initialView = canViewReports && (rawView === "charts" || rawView === "operations") ? "charts" : "financial";
  // VAT pages are part of the Reports module.
  const canViewTax = canViewReports;
  const hiddenNavPaths = getHiddenNavPaths(businessId, user.id);
  const showEmailsWidget = canViewSales;
  const showPdcsNav = canViewBanking && isNavPathVisible("/banking/pdcs", hiddenNavPaths);
  const isChartView = initialView === "charts";

  const periodLabel = from || to
    ? `${from ? formatDate(from, { day: "numeric", month: "short", year: "numeric" }) : "start"} – ${to ? formatDate(to, { day: "numeric", month: "short", year: "numeric" }) : "today"}`
    : "all time";

  // Defer off-tab work: initial financial view never computes charts/trend/aging/forecast,
  // and chart view never queries financial KPIs or recent lists.
  const invoiceMetrics = !isChartView && canViewSales
    ? getOverviewInvoiceMetrics(businessId, user.id, { from, to })
    : null;
  const recentInvoices = invoiceMetrics?.recentInvoices ?? [];
  const bankBalance = !isChartView && canViewBanking ? getBankBalance(businessId, user.id) : null;
  const recentEmails = !isChartView && showEmailsWidget ? listSentEmails(businessId, user.id).slice(0, 4) : [];
  const preferences = !isChartView ? listPreferences(businessId, user.id) : {};
  const serverRange = !isChartView ? decodeServerRange(preferences) : undefined;

  // All 4 primary cards: posted sales, what customers owe, overdue, and Bank & Cash
  const allCards: KpiCardData[] = !isChartView
    ? [
        {
          id: "posted-sales",
          icon: "sales",
          label: "Posted sales",
          value: formatMoney(invoiceMetrics?.postedSalesBaseMinor ?? 0, currency),
          note: countLabel(invoiceMetrics?.postedSalesCount ?? 0, "posted invoice"),
          caption: periodLabel,
          tooltip: "Sales invoices less credit notes, dated in the selected period.",
          href: `/b/${businessId}/sales/invoices`,
        },
        {
          id: "outstanding",
          icon: "receivables",
          label: "Customers owe you",
          value: formatMoney(invoiceMetrics?.outstandingBaseMinor ?? 0, currency),
          note: countLabel(invoiceMetrics?.openCount ?? 0, "open invoice"),
          caption: "as of today",
          tooltip: "Unpaid amounts on all invoices, whatever the period.",
          href: `/b/${businessId}/sales/invoices?status=unpaid`,
        },
        {
          id: "overdue",
          icon: "overdue",
          label: "Overdue",
          value: formatMoney(invoiceMetrics?.overdueBaseMinor ?? 0, currency),
          note: countLabel(invoiceMetrics?.overdueCount ?? 0, "overdue invoice"),
          caption: "as of today",
          tooltip: "Invoices past their due date that are not fully paid.",
          href: `/b/${businessId}/sales/invoices?status=overdue`,
        },
        {
          id: "bank",
          icon: "bank",
          label: "Bank & cash",
          value: formatMoney(bankBalance ?? 0, currency),
          note: "Bank and cash balance",
          caption: "as of today",
          tooltip: "Total of your bank and cash account balances.",
          href: `/b/${businessId}/banking/accounts`,
        },
      ]
    : [];

  const today = getBusinessTodayIso();
  const payablesDue = !isChartView && canViewPurchases ? getPayablesDueSummary(businessId, user.id, today, 7) : null;
  const nextVat = !isChartView && canViewTax ? getNextVatReturn(businessId, user.id, today) : null;
  const unreconciled = !isChartView && canViewBanking ? getUnreconciledStatementSummary(businessId, user.id) : null;
  const pendingApprovals = !isChartView ? listApprovalRequests(businessId, user.id, { status: "pending" }) : [];
  const actionableApprovals = pendingApprovals.filter((r) => r.canApprove);
  const attentionCards: KpiCardData[] = [
    ...(payablesDue ? [{
      id: "payables-due",
      icon: "payables" as const,
      label: "Purchase invoices due (7 days)",
      value: formatMoney(payablesDue.dueBaseMinor, currency),
      note: payablesDue.overdueCount > 0
        ? `${countLabel(payablesDue.dueCount, "invoice")} · ${payablesDue.overdueCount} overdue`
        : `${countLabel(payablesDue.dueCount, "invoice")} due`,
      caption: "as of today",
      tooltip: "Unpaid purchase invoices due in the next 7 days, including overdue ones.",
      href: `/b/${businessId}/purchases/invoices?status=unpaid`,
      attention: payablesDue.overdueCount > 0,
    }] : []),
    ...(canViewTax ? [nextVat ? {
      id: "vat-due",
      icon: "vat" as const,
      label: "Next VAT return",
      value: formatMoney(nextVat.netVatMinor, currency),
      note: nextVat.daysUntilDue < 0
        ? `${nextVat.periodReference} · overdue by ${countLabel(-nextVat.daysUntilDue, "day")}`
        : `${nextVat.periodReference} · due in ${countLabel(nextVat.daysUntilDue, "day")}`,
      caption: `due ${formatDate(nextVat.filingDueDate)}`,
      tooltip: "VAT to pay (VAT on sales less VAT you can claim back) for the earliest open VAT period.",
      href: `/b/${businessId}/tax/vat/periods/${nextVat.periodId}`,
      attention: nextVat.daysUntilDue <= 7,
    } : {
      id: "vat-due",
      icon: "vat" as const,
      label: "Next VAT return",
      value: "—",
      note: "No open VAT period",
      tooltip: "Create a VAT period to track the next filing deadline.",
      href: `/b/${businessId}/tax/vat`,
    }] : []),
    ...(unreconciled ? [{
      id: "unreconciled",
      icon: "reconcile" as const,
      label: BANK_LINES_TO_CHECK,
      value: String(unreconciled.count),
      note: "from imported statements",
      tooltip: "Lines of your bank statement that nothing in your books is matched with yet.",
      href: unreconciled.busiestAccountId
        ? `/b/${businessId}/banking/accounts/${unreconciled.busiestAccountId}?section=imported&status=unmatched`
        : `/b/${businessId}/banking/accounts`,
      attention: unreconciled.count > 0,
    }] : []),
    // Approvals concern sales/purchase documents; users without either module
    // (e.g. warehouse-only) keep the "You can't open this page" state.
    ...(approvalsEnabled() && !isChartView && (canViewSales || canViewPurchases) ? [{
      id: "approvals",
      icon: "approvals" as const,
      label: "Approvals",
      value: String(actionableApprovals.length),
      note: actionableApprovals.length === 1 ? "document awaiting you" : "documents awaiting you",
      caption: pendingApprovals.length > actionableApprovals.length ? `${pendingApprovals.length} pending in total` : undefined,
      tooltip: "Documents waiting for your approval.",
      href: `/b/${businessId}/approvals`,
      attention: actionableApprovals.length > 0,
    }] : []),
  ];

  const cards = [
    ...allCards.filter(card => card.id === "bank" ? canViewBanking : canViewSales),
    ...attentionCards,
  ];

  // Financial trends & Receivables aging summary (only when chart view is active on initial SSR load)
  const trend = isChartView && canViewReports ? getMonthlyFinancialTrend(businessId, user.id, 6) : [];
  const aging = isChartView && canViewReports ? getReceivablesAgingSummary(businessId, user.id) : null;
  const initialForecast = isChartView && canViewReports ? getCashFlowForecastOverview(businessId, user.id) : null;
  const initialChartData: OverviewChartsPayload | null = isChartView
    ? { canViewReports, currency, trend, aging, forecast: initialForecast }
    : null;
  const pdcSummary = !isChartView && showPdcsNav ? getPdcMaturitySummary(businessId, user.id, 30) : null;
  const hasActivePdcs = Boolean(
    pdcSummary &&
      (pdcSummary.heldReceivableMinor > 0 ||
        pdcSummary.heldPayableMinor > 0 ||
        pdcSummary.dueSoonCount > 0 ||
        pdcSummary.overdueCount > 0 ||
        pdcSummary.upcomingCheques.length > 0),
  );


  const overviewSections = [
    ...(pendingApprovals.length > 0 ? [{ id: "approvals-banner", label: "Approval reminder" }] : []),
    ...(canViewReports ? [{ id: "financial-summary", label: "Financial summary" }] : []),
    ...(canViewSales ? [{ id: "recent-invoices", label: "Recent invoices" }] : []),
    ...(showEmailsWidget ? [{ id: "recent-emails", label: "Recent emails" }] : []),
    ...(showPdcsNav && hasActivePdcs ? [{ id: "pdc-tracker", label: "Post-dated cheques" }] : []),
  ];
  const columnSnapshots = decodeColumnSnapshots(preferences);

  return (
    <div className="page-container">
      <PageHeader title="Overview" />
      {started && <GetStarted businessId={businessId} list={started} />}

      <OverviewTabsLayout
        businessId={businessId}
        initialView={initialView}
        charts={canViewReports}
        initialChartData={initialChartData}
        financialView={
          isChartView ? null : (
          <CardCustomization
            businessId={businessId}
            cardsKey="overview-cards"
            sectionsKey="overview-sections"
            cards={cards.map(({ id, label }) => ({ id, label }))}
            sections={overviewSections}
            cardSnapshot={columnSnapshots["overview-cards"]}
            sectionSnapshot={columnSnapshots["overview-sections"]}
          >
          <div className="space-y-5">
            <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
              {/* The picker goes when nothing shown depends on the period. */}
              <CardGate ids={PERIOD_CARD_IDS} sectionIds={PERIOD_SECTION_IDS}>
                <OverviewControls from={from} to={to} serverRange={serverRange} businessId={businessId} />
              </CardGate>
              <div className="ml-auto"><CardCustomizeMenu /></div>
            </div>
            {pendingApprovals.length > 0 && <CustomizableSection id="approvals-banner">
              <Callout tone="warning" icon={ShieldCheck}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="font-medium text-foreground">
                    {actionableApprovals.length > 0
                      ? `${actionableApprovals.length} ${actionableApprovals.length === 1 ? "document" : "documents"} awaiting your approval`
                      : `${pendingApprovals.length} ${pendingApprovals.length === 1 ? "document" : "documents"} pending approval`}
                  </p>
                  <Button asChild size="sm">
                    <Link href={`/b/${businessId}/approvals`}>
                      Open approval queue <ArrowRight className="size-3.5" />
                    </Link>
                  </Button>
                </div>
              </Callout>
            </CustomizableSection>}
            <KpiCards cards={cards} />
            {canViewReports && <CustomizableSection id="financial-summary"><FinancialSummary businessId={businessId} userId={user.id} currency={currency} from={from} to={to} /></CustomizableSection>}
            <div className="flex flex-col gap-5 lg:flex-row">
              {canViewSales && <CustomizableSection id="recent-invoices" className="min-w-0 lg:flex-[2]"><section className="data-panel h-full">
                <div className="flex h-12 items-center justify-between border-b border-border px-4">
                  <h2 className="font-semibold">Recent invoices</h2>
                  <Link href={`/b/${businessId}/sales/invoices`} className="flex items-center gap-1 text-xs font-medium text-primary hover:underline">
                    View all <ArrowRight className="size-3.5" />
                  </Link>
                </div>
                {recentInvoices.length ? (
                  <div className="overflow-x-auto">
                    <table className="data-table phone-rows min-w-table-md">
                      <thead>
                        <tr>
                          <th>Invoice</th>
                          <th>Customer</th>
                          <th>Date</th>
                          <th className="text-right!">Total</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {recentInvoices.map((invoice) => (
                          <tr key={invoice.id} className="hover:bg-surface-muted/40">
                            <td data-place="detail">
                              <Link href={`/b/${businessId}/sales/invoices/${invoice.id}`} className="tabular font-medium text-primary hover:underline">
                                {shownNumber(invoice.invoiceNumber)}
                              </Link>
                            </td>
                            <td className="col-name" data-place="name"><div className="line-clamp-2">{invoice.customerName}</div></td>
                            <td data-place="detail2">{formatDate(invoice.invoiceDate, { day: "2-digit", month: "short" })}</td>
                            <td className="money text-right" data-place="amount">
                              {formatMoney(invoice.totalMinor, invoice.currencyCode, invoice.currencyMinorUnit)}
                            </td>
                            <td data-place="status">
                              {invoice.paymentStatus ? <PaymentStatusBadge status={invoice.paymentStatus} /> : <DocumentStatusBadge status={invoice.documentStatus} />}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="p-8 text-center">
                    <p className="font-medium">No recent invoices</p>
                    <p className="mt-1 text-sm text-muted-foreground">Create an invoice to see it listed here.</p>
                  </div>
                )}
              </section></CustomizableSection>}
              {showEmailsWidget && (
                <CustomizableSection id="recent-emails" className="min-w-0 lg:flex-1"><section className="data-panel h-full">
                  <div className="flex h-12 items-center justify-between border-b border-border px-4">
                    <h2 className="flex items-center gap-2 font-semibold">
                      <Mail className="size-4 text-muted-foreground" /> Recent emails
                    </h2>
                    <Link href={`/b/${businessId}/settings/email?tab=sent-emails`} className="flex items-center gap-1 text-xs font-medium text-primary hover:underline">
                      View all <ArrowRight className="size-3.5" />
                    </Link>
                  </div>
                  {recentEmails.length ? (
                    <ul className="divide-y divide-border">
                      {recentEmails.map((email) => {
                        const to = parseMailboxes(email.toAddresses)[0];
                        return (
                          <li key={email.id} className="hover:bg-surface-muted/40">
                            <Link href={`/b/${businessId}/emails/${email.id}`} className="block px-4 py-2.5">
                              <div className="flex items-center justify-between gap-3">
                                <p className="min-w-0 truncate text-sm font-medium text-foreground">{email.subject}</p>
                                <span className="shrink-0 text-xs text-muted-foreground">{formatDateTime(email.createdAt)}</span>
                              </div>
                              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                                To {to ? (to.name ?? to.email) : "—"}{email.relatedDocumentNumber ? ` · ${email.relatedDocumentNumber}` : ""}
                              </p>
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <div className="px-4 py-8 text-center">
                      <p className="text-sm font-medium">No emails sent yet</p>
                      <p className="mt-1 text-sm text-muted-foreground">Open an invoice and use the Email action.</p>
                    </div>
                  )}
                </section></CustomizableSection>
              )}
            </div>
              {showPdcsNav && pdcSummary && hasActivePdcs && (
                <CustomizableSection id="pdc-tracker"><section className="data-panel">
                  <div className="flex h-12 items-center justify-between border-b border-border px-4">
                    <h2 className="flex items-center gap-2 font-semibold">
                      <Landmark className="size-4 text-primary" /> Post-dated cheques
                    </h2>
                    <Link href={`/b/${businessId}/banking/pdcs`} className="flex items-center gap-1 text-xs font-medium text-primary hover:underline">
                      All cheques <ArrowRight className="size-3.5" />
                    </Link>
                  </div>
                  <div className="grid gap-4 p-4 sm:grid-cols-3 border-b border-border">
                    <div>
                      <p className="text-xs text-muted-foreground">Cheques to receive</p>
                      <p className="money mt-0.5 text-base font-semibold">{formatMoney(pdcSummary.heldReceivableMinor, currency)}</p>
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">Cheques to pay</p>
                      <p className="money mt-0.5 text-base font-semibold">{formatMoney(pdcSummary.heldPayableMinor, currency)}</p>
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">Due in 30 days / overdue</p>
                      <p className="mt-0.5 text-base font-semibold tabular-nums">
                        {pdcSummary.dueSoonCount} due soon · <span className={pdcSummary.overdueCount > 0 ? "text-danger" : ""}>{pdcSummary.overdueCount} overdue</span>
                      </p>
                    </div>
                  </div>
                  {pdcSummary.upcomingCheques.length > 0 ? (
                    <div className="overflow-x-auto">
                      <table className="data-table phone-rows min-w-table-md">
                        <thead>
                          <tr>
                            <th>Number</th>
                            <th>Type</th>
                            <th>Customer / supplier</th>
                            <th>Cheque date</th>
                            <th className="text-right!">Amount</th>
                            <th>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {pdcSummary.upcomingCheques.map((pdc) => (
                            <tr key={pdc.id}>
                              <td data-place="detail"><Link href={`/b/${businessId}/banking/pdcs/${pdc.id}`} className="tabular font-medium text-primary hover:underline">{pdc.pdcNumber}</Link></td>
                              <td className="text-xs">{pdc.direction === "receivable" ? "To receive" : "To pay"}</td>
                              <td className="col-name" data-place="name"><div className="line-clamp-2">{pdc.customerName || pdc.supplierName || "—"}</div></td>
                              <td data-place="detail2" className={pdc.maturityDate < pdcSummary.today ? "text-danger font-medium" : ""}>{formatDate(pdc.maturityDate)}</td>
                              <td className="money text-right" data-place="amount">{formatMoney(pdc.amountMinor, pdc.currencyCode)}</td>
                              <td data-place="status"><StatusBadge status={chequeStatus(pdc)} /></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="px-4 py-5 text-sm text-muted-foreground">
                      No cheques due in the next 30 days.
                    </div>
                  )}
                </section></CustomizableSection>
              )}
          </div>
          </CardCustomization>
          )
        }
      />
    </div>
  );
}

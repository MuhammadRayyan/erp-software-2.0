/**
 * What each report prints: its tables, from the same services and the same
 * query parameters as its page, so the PDF shows what the screen shows. One
 * entry per report page; the page's PDF button names the entry.
 */
import { formatAmount, formatMoney, getBusinessDateIso, getBusinessTodayIso } from "@/core/format";
import { validIsoDate } from "@/core/dates";
import type { PrintedReport } from "@/modules/document-templates/types";
import { sortByChart } from "@/modules/accounting/chart-layout";
import { journalSourceLabel } from "@/modules/accounting/journal-source";
import { getChartLayout } from "@/modules/accounting/services/account-group-service";
import { listAccounts } from "@/modules/accounting/services/account-service";
import { listBankAccounts } from "@/modules/banking/bank-account-service";
import { bankReportFilters } from "@/modules/banking/bank-entries";
import { getAllBankTransactionsReport, getReconciliationSummary } from "@/modules/banking/banking-report-service";
import { BANK_LINES_TO_CHECK, BANK_SAID, ENTRY_STATE, NOT_ON_STATEMENT } from "@/modules/banking/words";
import { getCurrencySettings, showsOtherCurrencies } from "@/modules/currency/exchange-rate";
import { getCustomer } from "@/modules/customers/customer-service";
import { maySeeCosts } from "@/modules/inventory/item-costs";
import { listInventoryItems } from "@/modules/inventory/inventory-item-service";
import { listInventoryLocations, usesInventoryLocations } from "@/modules/inventory/inventory-location-service";
import { formatQuantityMicros, formatUnitCostMicros, movementTypeLabel, MOVEMENT_TYPE_LABELS } from "@/modules/inventory/inventory-format";
import { getInventoryMovementReport, getItemsToDeliverReport, getItemsToReceiveReport, getStockOnHandReport, type ItemsOutstandingRow } from "@/modules/inventory/inventory-report-service";
import { marginPercent } from "@/modules/projects/project-summary";
import { getSupplier } from "@/modules/suppliers/supplier-service";
import { ownPurchaseNumber, purchaseDocumentName } from "@/modules/documents/engine/purchase-document-name";
import { getProject } from "@/modules/projects/project-service";
import { getProjectProfitability } from "@/modules/projects/project-view-service";
import { emirateLabels, taxDirectionLabels, vatCategoryLabels, vatReportBuckets, type Emirate, type VatCategory } from "@/modules/tax/uae-vat-config";
import { vatPeriodStatusText } from "@/modules/tax/vat-period-words";
import { getVatSnapshot } from "@/modules/tax/vat-period-service";
import { getVatDetailFilterOptions, getVatTransactionDetail, getVatWorkingPaper, vatDetailTotals, NO_EMIRATE } from "@/modules/tax/vat-report-service";
import { AGING_SIDES, agingBucketLabel, agingBucketOrder, agingByParty, CREDIT_LABELS, getPayablesAging, getReceivablesAging, type AgingReport, type AgingRow } from "./aging-service";
import { getCashFlowForecast } from "./cash-flow-forecast-service";
import { forecastDaysToShow } from "./cash-flow-forecast-words";
import { getCashFlowStatement, type CashFlowLine } from "./cash-flow-statement-service";
import { arrangeBalanceSheet, arrangeProfitAndLoss, type ReportGroup } from "./report-groups";
import {
  computeVariance,
  getComparativeBalanceSheet,
  getComparativeProfitAndLoss,
  getLedgerByAccount,
  getTrialBalance,
  ledgerFilters,
  ledgerWords,
} from "./report-service";
import { BROUGHT_FORWARD, COMPARE_WORDS, reportEnd, resolveComparativeBalanceDates, resolveComparativePnlPeriods } from "./report-periods";
import { getSalesByItem, getTradeByParty, ITEM_COLUMNS, PARTY_REPORTS, type ItemTradeRow, type PartyTradeRow, type ProfitLossCheck } from "./trade-report-service";

type Query = Record<string, string | undefined>;
type Column = PrintedReport["tables"][number]["columns"][number];
type Row = PrintedReport["tables"][number]["rows"][number];
/** `day` writes a date the way the business prints dates; one never breaks across lines. */
type Context = { businessId: string; userId: string; currency: string; query: Query; day: Day; /** Of the financial year. */ startMonth?: number };
type Day = (iso: string) => string;

export type ReportPrint = PrintedReport & {
  title: string;
  /** Printed under the title: the period, and the filters in use. */
  details: { label: string; value: string | null | undefined }[];
};

/** About 50 pages. 5,000 rows took 8 s on the 3-core dev machine; the printer gives up after 15 s, and the test server has one core. */
export const REPORT_PDF_MAX_ROWS = 2_000;

const NONE = "–";
const text = (label: string, width?: string): Column => ({ label, width });
const number = (label: string, width?: string): Column => ({ label, width, right: true });
const blank = (columns: number) => Array.from({ length: columns }, () => "");

/** A zero is a dash, as on the page. */
const amounts = (currency: string, minorUnit?: number) => (minor: number | null | undefined) => (minor ? formatAmount(minor, currency, minorUnit) : NONE);

function period({ query, day }: Pick<Context, "query" | "day">) {
  const from = validIsoDate(query.dateFrom);
  const to = validIsoDate(query.dateTo);
  if (from && to) return `${day(from)} – ${day(to)}`;
  return from ? `From ${day(from)}` : to ? `Up to ${day(to)}` : "All dates";
}

/** The period of a report that ends today when no other day is chosen. */
function periodToDate({ query, day }: Pick<Context, "query" | "day">) {
  return period({ query: { ...query, dateTo: reportEnd(query.dateTo, query.dateFrom) }, day });
}

/** The decimals of each currency the business uses, as set in its currency list. */
const minorUnits = ({ businessId, userId }: Context) => new Map(getCurrencySettings(businessId, userId).currencies.map((currency) => [currency.code, currency.minor_unit]));

const percent = (value: number | null) => (value === null ? NONE : `${value > 0 ? "+" : ""}${value}%`);

/** Lines, subtotals and changes shared by the profit and loss and the balance sheet. */
function comparative(currency: string, columns: number) {
  const amount = amounts(currency);
  const changes = columns === 2;
  const cells = (label: string, values: readonly number[]) => {
    const { varianceMinor, variancePercent } = changes ? computeVariance(values[0], values[1]) : { varianceMinor: null, variancePercent: null };
    return [label, ...values.map(amount), ...(changes ? [amount(varianceMinor), percent(variancePercent)] : [])];
  };
  return {
    columns: (labels: string[]): Column[] => [text("Account"), ...labels.map((label) => number(label, columns > 2 ? "15%" : "20%")), ...(changes ? [number(COMPARE_WORDS.change, "16%"), number(COMPARE_WORDS.changePercent, "11%")] : [])],
    heading: (label: string, indent?: number): Row => ({ kind: "heading", indent, cells: [label, ...blank(columns + (changes ? 2 : 0))] }),
    line: (label: string, values: readonly number[], indent = 1): Row => ({ indent, cells: cells(label, values) }),
    total: (label: string, values: readonly number[], indent?: number): Row => ({ kind: "total", indent, cells: cells(label, values) }),
    grand: (label: string, values: readonly number[]): Row => ({ kind: "grand", cells: cells(label, values) }),
  };
}

function profitAndLoss({ businessId, userId, currency, query, day, startMonth }: Context): ReportPrint {
  const basis = query.basis === "cash" ? "cash" : "accrual";
  const periods = resolveComparativePnlPeriods(query, startMonth);
  const rows = getComparativeProfitAndLoss(businessId, userId, periods, basis);
  const pnl = arrangeProfitAndLoss(rows, getChartLayout(businessId, userId), periods.length);
  const print = comparative(currency, periods.length);
  const group = (entry: ReportGroup<(typeof rows)[number]>): Row[] => [
    print.heading(entry.name),
    ...entry.rows.map((row) => print.line(row.name, row.amountsMinor)),
    print.total(`Total ${entry.name}`, entry.totalsMinor),
  ];
  return {
    title: "PROFIT & LOSS",
    details: [
      ...(periods.length === 1 ? [{ label: "Period", value: periodToDate({ query, day }) }] : []),
      { label: "Basis", value: basis === "cash" ? "Cash" : "Accrual" },
      { label: "Currency", value: currency },
    ],
    tables: [{
      columns: print.columns(periods.length === 1 ? ["Amount"] : periods.map((entry) => entry.label)),
      rows: [
        ...pnl.income.flatMap(group),
        ...(pnl.totalIncomeMinor.some(Boolean) ? [print.grand("Total income", pnl.totalIncomeMinor)] : []),
        ...pnl.costOfSales.flatMap(group),
        ...(pnl.costOfSales.length ? [print.grand("Gross profit", pnl.grossProfitMinor)] : []),
        ...pnl.expenses.flatMap(group),
        print.grand("Net profit / (loss)", pnl.netProfitMinor),
      ],
    }],
  };
}

function balanceSheet({ businessId, userId, currency, query, day }: Context): ReportPrint {
  const dates = resolveComparativeBalanceDates(query);
  const { accounts, retainedEarningsMinor, profit } = getComparativeBalanceSheet(businessId, userId, dates);
  const sheet = arrangeBalanceSheet(accounts, retainedEarningsMinor, getChartLayout(businessId, userId), dates.length);
  const print = comparative(currency, dates.length);
  const section = (title: string, groups: ReportGroup<(typeof accounts)[number]>[], totals: number[]): Row[] => {
    if (groups.length === 0 && title !== "Equity") return [];
    const flat = groups.length <= 1;
    return [
      print.heading(title),
      ...groups.flatMap((entry) => flat
        ? entry.rows.map((row) => print.line(row.name, row.amountsMinor))
        : [print.heading(entry.name, 1), ...entry.rows.map((row) => print.line(row.name, row.amountsMinor, 2)), print.total(`Total ${entry.name}`, entry.totalsMinor, 1)]),
      ...(title === "Equity" ? profit.filter((line) => line.amountsMinor.some(Boolean)).map((line) => print.line(line.name, line.amountsMinor)) : []),
      print.total(`Total ${title}`, totals),
    ];
  };
  return {
    title: "BALANCE SHEET",
    details: [
      ...(dates.length === 1 ? [{ label: "As at", value: day(dates[0].throughDate) }] : []),
      { label: "Currency", value: currency },
    ],
    tables: [{
      columns: print.columns(dates.length === 1 ? ["Amount"] : dates.map((entry) => entry.label)),
      rows: [
        ...section("Assets", sheet.assets, sheet.totalAssetsMinor),
        ...section("Liabilities", sheet.liabilities, sheet.totalLiabilitiesMinor),
        ...section("Equity", sheet.equity, sheet.totalEquityMinor),
        print.grand("Total assets", sheet.totalAssetsMinor),
        print.grand("Total liabilities & equity", sheet.totalLiabilitiesAndEquityMinor),
      ],
    }],
  };
}

function trialBalance({ businessId, userId, currency, query, day }: Context): ReportPrint {
  const throughDate = validIsoDate(query.throughDate) ?? getBusinessTodayIso();
  const report = getTrialBalance(businessId, userId, throughDate);
  const layout = getChartLayout(businessId, userId);
  const amount = amounts(currency);
  return {
    title: "TRIAL BALANCE",
    details: [{ label: "As at", value: day(throughDate) }, { label: "Currency", value: currency }],
    tables: [{
      columns: [text("Account"), text("Type", "18%"), number("Debit", "20%"), number("Credit", "20%")],
      rows: [
        ...sortByChart(report.accounts, layout.groups, layout.membership).map((account): Row => ({ cells: [account.name, capital(account.type), amount(account.debitMinor), amount(account.creditMinor)] })),
        { kind: "grand", cells: ["Total", "", amount(report.debitMinor), amount(report.creditMinor)] },
      ],
    }],
  };
}

/** The ledger by account: what was brought forward, its entries, and the balance they leave; also accounts that only carry a balance. */
function generalLedger({ businessId, userId, currency, query: asked, day }: Context): ReportPrint {
  const query = ledgerFilters(asked);
  const amount = amounts(currency);
  const accounts = getLedgerByAccount(businessId, userId, query);
  const from = validIsoDate(query.dateFrom);
  return {
    title: "GENERAL LEDGER",
    details: [
      { label: "Period", value: periodToDate({ query, day }) },
      { label: "Account", value: query.accountId ? listAccounts(businessId, userId).find((account) => account.id === query.accountId)?.name : null },
      { label: "Customer", value: query.customerId ? getCustomer(businessId, userId, query.customerId)?.name : null },
      { label: "Supplier", value: query.supplierId ? getSupplier(businessId, userId, query.supplierId)?.name : null },
      { label: "Project", value: query.projectId ? projectName(businessId, userId, query.projectId) : null },
      { label: "Currency", value: currency },
    ],
    tables: [{
      columns: [text("Date", "11%"), text("Document", "19%"), text("Description"), number("Debit", "13%"), number("Credit", "13%"), number("Balance", "14%"), text("Entry", "9%")],
      rows: accounts.flatMap((account): Row[] => [
        { kind: "heading", cells: [account.name, ...blank(6)] },
        ...(from ? [{ cells: [day(from), "", BROUGHT_FORWARD, "", "", formatAmount(account.openingMinor, currency), ""] }] : []),
        ...account.entries.map((row) => {
          const { name, words } = ledgerWords(row);
          return { cells: [day(row.date), [journalSourceLabel(row.source_type), row.reference].filter(Boolean).join("\n"), [name, words].filter(Boolean).join("\n"), amount(row.debit_minor), amount(row.credit_minor), formatAmount(row.balanceMinor, currency), row.entry_number] };
        }),
        { kind: "total", cells: ["Total", "", "", amount(account.debitMinor), amount(account.creditMinor), formatAmount(account.closingMinor, currency), ""] },
      ]),
    }],
  };
}

/** The supplier's own number with ours behind it; one number where there is no other. */
const documentNames = (row: AgingRow) => {
  const name = { supplierInvoiceNumber: row.supplier_number, internalNumber: row.document_number };
  return [purchaseDocumentName(name), ownPurchaseNumber(name)].filter((part): part is string => Boolean(part));
};

function aging(side: "receivable" | "payable", report: AgingReport, context: Context): ReportPrint {
  const { currency, day } = context;
  const units = minorUnits(context);
  const twoAmounts = showsOtherCurrencies(context.businessId, context.userId) || report.rows.some((row) => row.currency_code !== currency);
  const second = (cell: string) => (twoAmounts ? [cell] : []);
  const { tieOut } = report;
  const amount = amounts(currency);
  const words = AGING_SIDES[side];
  const { parties, owedMinor, creditsMinor } = agingByParty(report.rows);
  const totalRow = (label: string, minor: number, kind: Row["kind"]): Row => ({ kind, cells: [label, "", "", "", ...second(""), formatAmount(minor, currency)] });
  return {
    title: side === "receivable" ? "ACCOUNTS RECEIVABLE" : "ACCOUNTS PAYABLE",
    details: [{ label: "As at", value: day(report.asOfDate) }, { label: "Currency", value: currency }],
    tables: [
      {
        columns: agingBucketOrder.map((bucket) => number(agingBucketLabel(bucket))).concat(number("Total")),
        rows: [{ cells: [...agingBucketOrder.map((bucket) => amount(report.bucketTotals[bucket])), amount(tieOut.subledgerMinor)] }],
      },
      {
        columns: [text(words.party), text("Date", "13%"), text("Due", "13%"), text("Age", "10%"), number("Open amount", "18%"), ...(twoAmounts ? [number(`In ${currency}`, "16%")] : [])],
        rows: [
          ...parties.flatMap(({ name, totalMinor, rows }): Row[] => [
            { kind: "heading", cells: [name, "", "", "", ...second(""), formatAmount(totalMinor, currency)] },
            ...rows.map((row): Row => ({
              indent: 1,
              cells: [
                [...documentNames(row), ...(row.age_bucket === "Credit" ? [CREDIT_LABELS[row.document_kind]] : [])].join(" · "),
                day(row.document_date),
                row.document_kind === "invoice" ? day(row.due_date) : NONE,
                row.age_bucket === "Credit" ? NONE : agingBucketLabel(row.age_bucket),
                ...second(formatMoney(row.foreign_open_minor, row.currency_code, units.get(row.currency_code))),
                formatAmount(row.base_carrying_minor, currency),
              ],
            })),
          ]),
          ...(creditsMinor ? [totalRow(words.owed, owedMinor, "total"), totalRow(words.credits, creditsMinor, "total")] : []),
          totalRow("Total", tieOut.subledgerMinor, "grand"),
        ],
      },
      {
        title: "Check against the ledger",
        columns: [text(""), number("Amount", "20%")],
        rows: [
          { cells: ["Total of this report", formatAmount(tieOut.subledgerMinor, currency)] },
          ...tieOut.revaluations.map((run): Row => ({ cells: [`FX revaluation ${run.number}`, formatAmount(run.amountMinor, currency)] })),
          { cells: [tieOut.controlAccountId ? `Ledger balance · ${tieOut.controlAccountName}` : "Ledger balance (no account set)", formatAmount(tieOut.glMinor, currency)] },
          { kind: "total", cells: [`Difference (${tieOut.differenceMinor ? "does not match" : "matches"})`, formatAmount(tieOut.differenceMinor, currency)] },
        ],
      },
    ],
  };
}

function cashFlowForecast({ businessId, userId, currency, query, day }: Context): ReportPrint {
  const horizonDays = query.horizon === "60" ? 60 : query.horizon === "90" ? 90 : 30;
  const forecast = getCashFlowForecast(businessId, userId, { horizonDays, asOfDate: query.asOfDate });
  const { summary, dailyLedger } = forecast;
  // The forecast lists every open document; printed are those its totals count.
  const [inflows, outflows] = [forecast.inflows, forecast.outflows].map((list) => list.filter((item) => item.daysFromAsOf <= horizonDays)) as [typeof forecast.inflows, typeof forecast.outflows];
  const amount = amounts(currency);
  const documents = (title: string, party: string, rows: { name: string; number: string; dueDate: string; minor: number; isOverdue: boolean }[]) => ({
    title,
    columns: [text(party), text("Document", "20%"), text("Due", "20%"), number("Amount", "18%")],
    rows: [
      ...rows.map((row): Row => ({ cells: [row.name, row.number, row.isOverdue ? `${day(row.dueDate)} · overdue` : day(row.dueDate), formatAmount(row.minor, currency)] })),
      { kind: "total" as const, cells: ["Total", "", "", formatAmount(rows.reduce((total, row) => total + row.minor, 0), currency)] },
    ],
  });
  return {
    title: "CASH FLOW FORECAST",
    details: [{ label: "From", value: day(summary.asOfDate) }, { label: "Days ahead", value: String(horizonDays) }, { label: "Currency", value: currency }],
    tables: [
      {
        columns: [number("Cash now"), number("Money in"), number("Money out"), number(`Cash in ${horizonDays} days`), number("Lowest cash"), number("On")],
        rows: [{ cells: [formatAmount(summary.startingCashMinor, currency), amount(summary.totalInflowsMinor), amount(-summary.totalOutflowsMinor), formatAmount(summary.projectedClosingCashMinor, currency), formatAmount(summary.minimumProjectedCashMinor, currency), day(summary.minimumProjectedDate)] }],
      },
      {
        title: "By day",
        columns: [text("Date"), number("Opening", "20%"), number("Money in", "20%"), number("Money out", "20%"), number("Closing", "20%")],
        rows: forecastDaysToShow(dailyLedger).map((entry) => ({
          cells: [entry.isToday ? `${day(entry.date)} (today and overdue)` : day(entry.date), formatAmount(entry.openingBalanceMinor, currency), amount(entry.inflowsMinor), amount(-entry.outflowsMinor), formatAmount(entry.closingBalanceMinor, currency)],
        })),
      },
      ...(inflows.length ? [documents("Money in", "Customer", inflows.map((item) => ({ name: item.customerName, number: item.documentNumber, dueDate: item.dueDate, minor: item.baseCarryingMinor, isOverdue: item.isOverdue })))] : []),
      ...(outflows.length ? [documents("Money out", "Paid to", outflows.map((item) => ({ name: item.supplierName, number: item.supplierInvoiceNumber || item.documentNumber, dueDate: item.dueDate, minor: item.baseCarryingMinor, isOverdue: item.isOverdue })))] : []),
    ],
  };
}

function cashFlowStatement({ businessId, userId, currency, query, day }: Context): ReportPrint {
  const statement = getCashFlowStatement(businessId, userId, query);
  const amount = (minor: number) => formatAmount(minor, currency);
  const line = (indent?: number) => ({ name, amountMinor }: CashFlowLine): Row => ({ indent, cells: [name, amount(amountMinor)] });
  return {
    title: "CASH FLOW STATEMENT",
    details: [{ label: "Period", value: periodToDate({ query, day }) }, { label: "Currency", value: currency }],
    tables: [
      {
        columns: [text("Cash flow"), number("Amount", "25%")],
        rows: [
          { kind: "total", cells: ["Opening balance", amount(statement.openingMinor)] },
          ...statement.sections.flatMap((section): Row[] => [
            { kind: "heading", cells: [section.title, ""] },
            ...section.lines.map(line(1)),
            { kind: "total", cells: [`Net cash from ${section.title.toLowerCase()}`, amount(section.totalMinor)] },
          ]),
          ...statement.otherLines.map(line()),
          { kind: "grand", cells: ["Closing balance", amount(statement.closingMinor)] },
        ],
      },
      {
        title: "Bank and cash accounts",
        columns: [text("Account"), number("Opening balance", "25%"), number("Closing balance", "25%")],
        rows: [
          ...statement.accounts.map((account): Row => ({ cells: [account.name, amount(account.openingMinor), amount(account.closingMinor)] })),
          { kind: "total", cells: ["Total", amount(statement.openingMinor), amount(statement.closingMinor)] },
        ],
      },
    ],
  };
}

function profitLossCheck(check: ProfitLossCheck | null, currency: string): ReportPrint["tables"] {
  if (!check) return [];
  const cells = (row: { label: string; amountMinor: number }) => [row.label, formatAmount(row.amountMinor, currency)];
  return [{ title: "Check against the profit and loss", columns: [text(""), number("Amount", "20%")], rows: [...check.rows.map((row): Row => ({ cells: cells(row) })), { kind: "total", cells: cells(check.total) }] }];
}

const tradeDetails = ({ businessId, userId, currency, query, day }: Context) => [
  { label: "Period", value: periodToDate({ query, day }) },
  { label: "Project", value: query.projectId ? projectName(businessId, userId, query.projectId) : null },
  { label: "Currency", value: currency },
];

function partyTrade(report: keyof typeof PARTY_REPORTS, context: Context): ReportPrint {
  const { businessId, userId, currency, query } = context;
  const { side, title, party, columns } = PARTY_REPORTS[report];
  const { rows, totals, check } = getTradeByParty(businessId, userId, side, query);
  const amount = amounts(currency);
  const cells = (row: PartyTradeRow) => [row.name, row.invoices ? String(row.invoices) : NONE, ...columns.slice(1).map(([key]) => amount(Number(row[key])))];
  return {
    title: title.toUpperCase(),
    details: tradeDetails(context),
    tables: [
      { columns: [text(party), ...columns.map(([key, label]) => number(label, key === "invoices" ? "9%" : "14%"))], rows: [...rows.map((row): Row => ({ cells: cells(row) })), { kind: "grand", cells: cells(totals) }] },
      ...profitLossCheck(check, currency),
    ],
  };
}

function salesByItem(context: Context): ReportPrint {
  const { businessId, userId, currency, query } = context;
  const { items, freeText, totals, check } = getSalesByItem(businessId, userId, { ...query, partyId: query.customerId });
  const amount = amounts(currency);
  const cells = (name: string, row: Pick<ItemTradeRow, "netMinor" | "creditMinor" | "afterMinor"> & Partial<ItemTradeRow>) =>
    [name, row.quantityMicros ? `${formatQuantityMicros(row.quantityMicros)} ${row.unitName ?? ""}`.trim() : NONE, amount(row.averageMinor), amount(row.netMinor), amount(row.creditMinor), amount(row.afterMinor)];
  const nested = items.length > 0;
  return {
    title: "SALES BY ITEM",
    details: [{ label: "Customer", value: query.customerId ? getCustomer(businessId, userId, query.customerId)?.name : null }, ...tradeDetails(context)],
    tables: [
      {
        columns: [text(nested ? "Item" : "Description"), ...ITEM_COLUMNS.map(([, label]) => number(label, "14%"))],
        rows: [
          ...items.map((row): Row => ({ cells: cells(row.sku ? `${row.name} · ${row.sku}` : row.name, row) })),
          ...(nested && freeText.rows.length ? [{ kind: "heading" as const, cells: cells("No item", freeText) }] : []),
          ...freeText.rows.map((row): Row => ({ indent: nested ? 1 : undefined, cells: cells(row.name, row) })),
          { kind: "grand", cells: cells("Total", totals) },
        ],
      },
      ...profitLossCheck(check, currency),
    ],
  };
}

function projectProfitability({ businessId, userId, currency, query, day }: Context): ReportPrint {
  const rows = getProjectProfitability(businessId, userId, query);
  const amount = amounts(currency);
  const cells = (revenue: number, cost: number) => {
    const margin = marginPercent(revenue, cost);
    return [amount(revenue), amount(cost), amount(revenue - cost), margin === null ? NONE : `${margin.toFixed(1)}%`];
  };
  return {
    title: "PROJECT PROFITABILITY",
    details: [
      { label: "Period", value: periodToDate({ query, day }) },
      { label: "Status", value: query.status ? capital(query.status) : null },
      { label: "Customer", value: query.customerId ? getCustomer(businessId, userId, query.customerId)?.name : null },
      { label: "Project", value: query.projectId ? projectName(businessId, userId, query.projectId) : null },
      { label: "Currency", value: currency },
    ],
    tables: [{
      columns: [text("Project"), text("Customer", "18%"), text("Status", "11%"), number("Revenue", "14%"), number("Cost", "14%"), number("Gross profit", "14%"), number("Margin", "9%")],
      rows: [
        ...rows.map((row): Row => ({ cells: [`${row.code} · ${row.name}`, row.customer_name ?? NONE, capital(row.status), ...cells(row.revenue_minor, row.cost_minor)] })),
        { kind: "grand", cells: ["Total", "", "", ...cells(sum(rows, "revenue_minor"), sum(rows, "cost_minor"))] },
      ],
    }],
  };
}

function stockOnHand({ businessId, userId, currency, query, day }: Context): ReportPrint {
  const costs = maySeeCosts(businessId, userId);
  const rows = getStockOnHandReport(businessId, userId, { itemId: query.itemId, locationId: query.locationId, activeOnly: query.active === "1" });
  const several = usesInventoryLocations(businessId, userId);
  return {
    title: "STOCK ON HAND",
    details: [{ label: "As at", value: day(getBusinessTodayIso()) }, ...stockFilters(businessId, userId, query), { label: "Items", value: query.active === "1" ? "Active only" : null }, { label: "Currency", value: currency }],
    tables: [{
      columns: [text("Item"), text("SKU", "13%"), ...(several ? [text("Location", "20%")] : []), number("Quantity", "14%"), ...(costs ? [number("Average cost", "14%"), number("Value", "15%")] : [])],
      rows: [
        ...rows.map((row): Row => ({ cells: [row.item_name, row.sku ?? NONE, ...(several ? [`${row.location_code} · ${row.location_name}`] : []), `${formatQuantityMicros(row.quantity_micros)} ${row.unit_name}`, ...(costs ? [formatUnitCostMicros(row.average_unit_cost_micros, currency), formatAmount(row.value_minor, currency)] : [])] })),
        ...(costs ? [{ kind: "grand", cells: ["Total", ...(several ? [""] : []), "", "", "", formatAmount(sum(rows, "value_minor"), currency)] } satisfies Row] : []),
      ],
    }],
  };
}

function inventoryMovement({ businessId, userId, currency, query, day }: Context): ReportPrint {
  const costs = maySeeCosts(businessId, userId);
  const rows = getInventoryMovementReport(businessId, userId, query);
  const several = usesInventoryLocations(businessId, userId);
  const quantity = (micros: number) => (micros > 0 ? formatQuantityMicros(micros) : NONE);
  return {
    title: "INVENTORY MOVEMENT",
    details: [
      { label: "Period", value: period({ query, day }) },
      ...stockFilters(businessId, userId, query),
      { label: "Type", value: query.movementType ? MOVEMENT_TYPE_LABELS[query.movementType] : null },
      { label: "Project", value: query.projectId ? projectName(businessId, userId, query.projectId) : null },
      { label: "Currency", value: currency },
    ],
    tables: [{
      columns: [text("Date", "10%"), text("Item"), text("Type", "13%"), text("Reference", "19%"), ...(several ? [text("Location", "9%")] : []), number("In", "8%"), number("Out", "8%"), number("Balance", "9%"), ...(costs ? [number("Value", "11%")] : [])],
      rows: rows.map((row) => {
        const moved = Number(row.quantity_delta_micros);
        return { cells: [day(String(row.date)), `${row.item_name}${row.unit_name ? ` (${row.unit_name})` : ""}`, movementTypeLabel(String(row.movement_type), String(row.source_type)), `${String(row.description ?? NONE)}${row.project_name ? `\n${String(row.project_code)} · ${String(row.project_name)}` : ""}`, ...(several ? [String(row.location_code)] : []), quantity(moved), quantity(-moved), formatQuantityMicros(Number(row.running_quantity_micros)), ...(costs ? [formatAmount(Number(row.value_delta_minor), currency)] : [])] };
      }),
    }],
  };
}

function outstandingItems(title: string, party: string, done: string, rows: ItemsOutstandingRow[], day: Day): ReportPrint {
  return {
    title,
    details: [{ label: "As at", value: day(getBusinessTodayIso()) }],
    tables: [{
      columns: [text("Document", "14%"), text(party, "21%"), text("Item"), number(done === "Received" ? "Ordered" : "Required", "12%"), number(done, "10%"), number("Remaining", "11%"), text("Expected", "12%")],
      rows: rows.map((row) => ({ cells: [row.document_number, row.party_name, `${row.sku ? `${row.sku} · ` : ""}${row.item_name}`, `${formatQuantityMicros(row.quantity_micros)} ${row.unit_name ?? ""}`.trim(), formatQuantityMicros(row.done_micros), formatQuantityMicros(row.left_micros), row.expected_date ? day(row.expected_date) : NONE] })),
    }],
  };
}

const BANK_SOURCES: Record<string, string> = { receipt: "Receipts", supplier_payment: "Payments", customer_refund: "Customer refunds", supplier_refund: "Supplier refunds", salary_payment: "Salary payments", employee_advance: "Employee advances", employee_advance_repayment: "Advance repayments", bank_transaction: "Bank transactions", bank_transfer: "Transfers" };

/** Bank movements by account, oldest first, each account in its own currency. */
function bankTransactions(context: Context): ReportPrint {
  const { businessId, userId, query, day } = context;
  const units = minorUnits(context);
  const rows = getAllBankTransactionsReport(businessId, userId, bankReportFilters(query));
  const byAccount = [...Map.groupBy(rows, (row) => row.bank_account_id).values()].sort((a, b) => a[0].bank_account_name.localeCompare(b[0].bank_account_name));
  return {
    title: "BANK TRANSACTIONS",
    details: [
      { label: "Period", value: periodToDate({ query, day }) },
      { label: "Account", value: query.bankAccountId ? listBankAccounts(businessId, userId).find((account) => account.id === query.bankAccountId)?.name : null },
      { label: "Type", value: query.sourceType ? BANK_SOURCES[query.sourceType] : null },
      { label: "Reconciled", value: query.reconciled ? capital(query.reconciled) : null },
    ],
    tables: byAccount.map((entries) => {
      const { currency_code: currency } = entries[0];
      const amount = amounts(currency, units.get(currency));
      return {
        title: `${entries[0].bank_account_name} (${currency})`,
        columns: [text("Date", "10%"), text("Type", "13%"), text("Name"), text("Reference", "12%"), number("Money in", "12%"), number("Money out", "12%"), number("Balance", "12%"), text("Bank statement", "12%")],
        rows: [
          ...entries.toReversed().map((row): Row => ({ cells: [day(row.date), [journalSourceLabel(row.source_type), row.number].filter(Boolean).join("\n"), [row.name, row.description].filter(Boolean).join("\n"), row.reference ?? "", amount(row.money_in_minor), amount(row.money_out_minor), formatAmount(row.balance_minor, currency, units.get(currency)), row.state ? ENTRY_STATE[row.state] : ""] })),
          { kind: "total", cells: ["Total", "", "", "", amount(sum(entries, "money_in_minor")), amount(sum(entries, "money_out_minor")), "", ""] },
        ],
      };
    }),
  };
}

function reconciliationSummary(context: Context): ReportPrint {
  const { businessId, userId, day } = context;
  const units = minorUnits(context);
  const money = (minor: number, currency: string) => formatMoney(minor, currency, units.get(currency));
  return {
    title: "RECONCILIATION SUMMARY",
    details: [{ label: "As at", value: day(getBusinessTodayIso()) }],
    tables: [{
      columns: [text("Bank account"), text("Last reconciled", "13%"), number(BANK_SAID, "15%"), number(NOT_ON_STATEMENT, "15%"), number("In your books", "15%"), number("Difference", "12%"), number(BANK_LINES_TO_CHECK, "10%")],
      rows: getReconciliationSummary(businessId, userId).map(({ last, ...row }) => ({
        cells: [
          row.name,
          last ? day(last.date) : "Never",
          ...[last?.statementMinor, last?.notOnStatementMinor, last?.bookMinor, last?.differenceMinor].map((minor) => (minor === undefined ? NONE : money(minor, row.currency_code))),
          String(row.lines_to_check),
        ],
      })),
    }],
  };
}

function vatTransactions({ businessId, userId, currency, query, day }: Context): ReportPrint {
  const rows = getVatTransactionDetail(businessId, userId, query);
  const options = getVatDetailFilterOptions(businessId, userId);
  const vatPeriod = options.periods.find((entry) => entry.id === query.periodId);
  const amount = amounts(currency);
  return {
    title: "VAT TRANSACTIONS",
    details: [
      { label: "Period", value: vatPeriod ? `${vatPeriod.period_reference} (${day(vatPeriod.start_date)} – ${day(vatPeriod.end_date)})` : period({ query, day }) },
      { label: "Tax code", value: options.taxCodes.find((code) => code.id === query.taxCodeId)?.name },
      { label: "Category", value: query.category ? vatCategoryLabels[query.category as VatCategory] : null },
      { label: "Type", value: query.direction ? taxDirectionLabels[query.direction as "sales" | "purchases"] : null },
      { label: "Emirate", value: query.emirate === NO_EMIRATE ? "No emirate" : query.emirate ? emirateLabels[query.emirate as Emirate] : null },
      { label: "Document type", value: query.sourceType ? journalSourceLabel(query.sourceType) : null },
      { label: "Return line", value: vatReportBuckets.find((bucket) => bucket.id === query.bucket)?.label },
      { label: "Name", value: query.party },
      { label: "Currency", value: currency },
    ],
    tables: [{
      columns: [text("Tax date", "10%"), text("Document", "11%"), text("Customer / supplier"), text("Tax code", "11%"), text("Category", "11%"), text("Emirate", "8%"), number("Net", "11%"), number("VAT", "9%"), number("Claimable", "9%")],
      rows: [
        ...rows.map((row): Row => ({ cells: [day(row.tax_date), row.supplier_number ? `${row.supplier_number}\n${row.source_number}` : row.source_number, row.party_name ?? NONE, row.tax_code_name, vatCategoryLabels[row.vat_category as VatCategory] ?? row.vat_category, row.supply_emirate ? emirateLabels[row.supply_emirate] : NONE, amount(row.net_amount_minor), amount(row.vat_amount_minor), amount(row.recoverable_vat_minor)] })),
        ...vatDetailTotals(rows).map((total): Row => ({ kind: "total", cells: [total.label, "", "", "", "", "", amount(total.netMinor), amount(total.vatMinor), amount(total.recoverableMinor)] })),
      ],
    }],
  };
}

/** The return as the books have it now, or with `snapshotId` as it was when it was filed. */
function vatReturn({ businessId, userId, currency, query, day }: Context): ReportPrint {
  if (!query.periodId) throw new Error("VAT period not found.");
  const kept = query.snapshotId ? getVatSnapshot(businessId, userId, query.periodId, query.snapshotId) : null;
  if (query.snapshotId && !kept) throw new Error("The filed return was not found.");
  const report = kept ?? getVatWorkingPaper(businessId, userId, query.periodId);
  const { vat201 } = report;
  const amount = (minor: number) => formatAmount(minor, currency);
  const boxes = (list: typeof vat201.outputs) => list.map((box): Row => ({ kind: box.box === "8" || box.box === "11" ? "total" : undefined, cells: [box.box, box.label, amount(box.amountMinor), amount(box.vatMinor)] }));
  return {
    title: "VAT RETURN",
    details: [
      { label: "Period", value: `${report.period.period_reference} (${day(report.period.start_date)} – ${day(report.period.end_date)})` },
      { label: "Due", value: day(report.period.filing_due_date) },
      kept
        ? { label: kept.filedExternally ? "Filed" : "Finalized", value: kept.filedExternally ? [day(kept.filedExternally.filedAt), kept.filedExternally.filingReference].filter(Boolean).join(" · ") : day(getBusinessDateIso(kept.createdAt)) }
        : { label: "Status", value: vatPeriodStatusText(report.period as Parameters<typeof vatPeriodStatusText>[0], getBusinessTodayIso()) },
      { label: "Needs review", value: report.reviewCount ? `${report.reviewCount} without a VAT category` : null },
      { label: "Currency", value: currency },
    ],
    tables: [
      {
        title: "VAT201 return boxes",
        columns: [text("Box", "8%"), text("Description"), number("Amount", "20%"), number("VAT", "18%")],
        rows: [
          ...boxes(vat201.outputs),
          ...boxes(vat201.inputs),
          { cells: ["12", "Total value of due tax for the period", "", amount(vat201.box12TotalDueMinor)] },
          { cells: ["13", "Total value of recoverable tax for the period", "", amount(vat201.box13RecoverableMinor)] },
          { kind: "grand", cells: ["14", "Payable tax for the period", "", amount(vat201.box14PayableMinor)] },
        ],
      },
      ...(report.adjustments.length ? [{
        title: "Adjustments",
        columns: [text("Type", "26%"), text("Reason"), number("VAT", "18%")],
        rows: report.adjustments.map((row) => ({ cells: [row.report_bucket === "output_vat_adjustment" ? "Output VAT adjustment" : "Input VAT adjustment", row.reference ? `${row.reason} · ${row.reference}` : row.reason, amount(row.vat_amount_minor)] })),
      }] : []),
    ],
  };
}

const capital = (value: string) => value.charAt(0).toUpperCase() + value.slice(1).replaceAll("_", " ");

function sum<K extends string>(rows: readonly Record<K, number>[], key: K) {
  return rows.reduce((total, row) => total + Number(row[key]), 0);
}

function projectName(businessId: string, userId: string, projectId: string) {
  const project = getProject(businessId, userId, projectId);
  return project ? `${project.code} · ${project.name}` : null;
}

function stockFilters(businessId: string, userId: string, query: Query) {
  return [
    { label: "Item", value: query.itemId ? String(listInventoryItems(businessId, userId, { withOutstanding: false }).find((item) => item.id === query.itemId)?.name ?? "") : null },
    { label: "Location", value: query.locationId && usesInventoryLocations(businessId, userId) ? String(listInventoryLocations(businessId, userId).find((location) => location.id === query.locationId)?.name ?? "") : null },
  ];
}

/** Every report that prints, by its page's name, which also says who may have it (`reportFileScope`). */
export const REPORT_PRINTS = {
  "profit-loss": { build: profitAndLoss },
  "balance-sheet": { build: balanceSheet },
  "trial-balance": { build: trialBalance },
  "general-ledger": { build: generalLedger },
  "accounts-receivable": { build: (context) => aging("receivable", getReceivablesAging(context.businessId, context.userId, context.query.asOf), context) },
  "accounts-payable": { build: (context) => aging("payable", getPayablesAging(context.businessId, context.userId, context.query.asOf), context) },
  "cash-flow-forecast": { build: cashFlowForecast },
  "cash-flow-statement": { build: cashFlowStatement },
  "sales-by-customer": { build: (context) => partyTrade("sales-by-customer", context) },
  "sales-by-item": { build: salesByItem },
  "purchases-by-supplier": { build: (context) => partyTrade("purchases-by-supplier", context) },
  "project-profitability": { build: projectProfitability },
  "stock-on-hand": { build: stockOnHand },
  "inventory-movement": { build: inventoryMovement },
  "items-to-deliver": { build: ({ businessId, userId, day }) => outstandingItems("ITEMS TO DELIVER", "Customer", "Delivered", getItemsToDeliverReport(businessId, userId), day) },
  "items-to-receive": { build: ({ businessId, userId, day }) => outstandingItems("ITEMS TO RECEIVE", "Supplier", "Received", getItemsToReceiveReport(businessId, userId), day) },
  "bank-transactions": { build: bankTransactions },
  "reconciliation-summary": { build: reconciliationSummary },
  "vat-transactions": { build: vatTransactions },
  "vat-return": { build: vatReturn },
} satisfies Record<string, { build: (context: Context) => ReportPrint }>;

export type ReportPrintKey = keyof typeof REPORT_PRINTS;
export const isReportPrint = (value: string): value is ReportPrintKey => Object.hasOwn(REPORT_PRINTS, value);

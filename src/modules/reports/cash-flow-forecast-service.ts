import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { validIsoDate } from "@/core/dates";
import { getBusinessTodayIso } from "@/core/format";
import { addMinor } from "@/modules/accounting/calculations/money";
import { journalSourceHref } from "@/modules/accounting/journal-source";
import { maySeePay, onePayrollRow, PAYROLL_DAY, PAYROLL_DAY_WORDS } from "@/modules/accounting/services/payroll-privacy";
import { STANDING_ENTRIES_SQL } from "./later-entries";
import { getBaseCurrency } from "@/modules/currency/currency";
import { periodLabel, periodStart } from "@/modules/payroll/payroll-periods";
import { salariesDueByMonth } from "@/modules/payroll/services/salaries-due";
import { getPayablesAging, getReceivablesAging, type AgingRow } from "./aging-service";

export type CashFlowHorizon = 30 | 60 | 90;

type ForecastLiquidAccount = {
  id: string;
  name: string;
  subtype: "bank" | "cash";
  bank_name: string | null;
  account_number_masked: string | null;
  currency_code: string;
  balance_minor: number;
};

type ForecastInflowItem = {
  /** Where it opens, when it is not a customer's invoice: money recorded with a date ahead. */
  href?: string | null;
  documentId: string;
  documentNumber: string;
  customerId: string;
  customerName: string;
  invoiceDate: string;
  dueDate: string;
  currencyCode: string;
  foreignOpenMinor: number;
  baseCarryingMinor: number;
  daysFromAsOf: number;
  isOverdue: boolean;
};

type ForecastOutflowItem = {
  /** Where it opens, when it is not a supplier's bill: a month's salaries, or money recorded with a date ahead. */
  href?: string | null;
  documentId: string;
  documentNumber: string;
  supplierInvoiceNumber: string;
  supplierId: string;
  supplierName: string;
  invoiceDate: string;
  dueDate: string;
  currencyCode: string;
  foreignOpenMinor: number;
  baseCarryingMinor: number;
  daysFromAsOf: number;
  isOverdue: boolean;
};

type ForecastDayLedger = {
  date: string;
  dayOffset: number;
  isToday: boolean;
  openingBalanceMinor: number;
  inflowsMinor: number;
  outflowsMinor: number;
  netChangeMinor: number;
  closingBalanceMinor: number;
  isDeficit: boolean;
  inflowCount: number;
  outflowCount: number;
};

type CashFlowForecastSummary = {
  asOfDate: string;
  horizonDays: CashFlowHorizon;
  baseCurrency: string;
  startingCashMinor: number;
  totalInflowsMinor: number;
  totalOutflowsMinor: number;
  netCashFlowMinor: number;
  projectedClosingCashMinor: number;
  minimumProjectedCashMinor: number;
  minimumProjectedDate: string;
  deficitDaysCount: number;
  firstDeficitDate: string | null;
  runwayStatus: "healthy" | "caution" | "deficit";
  overdueInflowsMinor: number;
  overdueOutflowsMinor: number;
};

export type CashFlowForecastData = {
  summary: CashFlowForecastSummary;
  accounts: ForecastLiquidAccount[];
  dailyLedger: ForecastDayLedger[];
  inflows: ForecastInflowItem[];
  outflows: ForecastOutflowItem[];
};

/** What the overview shows of the forecast: its figures and how many documents they add up, not the documents. */
export type CashFlowForecastOverview = { summary: CashFlowForecastSummary; inflowCount: number; outflowCount: number };

export type CashFlowForecastOptions = {
  horizonDays?: CashFlowHorizon;
  asOfDate?: string;
};

/** What the entries after a date change in bank and cash together, so a transfer between own accounts is not in it. */
function movementsAfter(sqlite: Database.Database, date: string) {
  return sqlite.prepare(`
    SELECT je.id, je.date, je.description, je.source_type AS sourceType, je.source_id AS sourceId, SUM(jl.debit_minor - jl.credit_minor) AS amountMinor
    FROM journal_entries je INNER JOIN journal_lines jl ON jl.journal_entry_id = je.id
    INNER JOIN accounts a ON a.id = jl.account_id AND a.subtype IN ('bank', 'cash') AND a.is_active = 1
    WHERE je.status = 'posted' AND je.date > ? AND ${STANDING_ENTRIES_SQL}
    GROUP BY je.id HAVING amountMinor <> 0 ORDER BY je.date, je.entry_number
  `).all(date) as { id: string; date: string; description: string; sourceType: string; sourceId: string; amountMinor: number }[];
}

export function getCashFlowForecast(
  businessId: string,
  userId: string,
  options: CashFlowForecastOptions = {},
): CashFlowForecastData {
  const { sqlite } = getBusinessDb(businessId, userId);
  const baseCurrency = getBaseCurrency(sqlite);
  const horizonDays: CashFlowHorizon =
    options.horizonDays === 60 ? 60 : options.horizonDays === 90 ? 90 : 30;
  const asOfDate = validIsoDate(options.asOfDate) ?? getBusinessTodayIso();

  // 1. Fetch liquid accounts (cash and bank) with balances as of asOfDate
  const rawAccounts = sqlite
    .prepare(`
      SELECT 
        a.id,
        a.name,
        a.subtype,
        ba.bank_name,
        ba.account_number_masked,
        COALESCE(ba.currency_code, ?) AS currency_code,
        COALESCE(
          (SELECT SUM(jl.debit_minor - jl.credit_minor)
           FROM journal_lines jl
           INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
           WHERE jl.account_id = a.id AND je.date <= ?),
          0
        ) AS balance_minor
      FROM accounts a
      LEFT JOIN bank_accounts ba ON ba.ledger_account_id = a.id
      WHERE a.subtype IN ('bank', 'cash') AND a.is_active = 1
      ORDER BY a.name
    `)
    .all(baseCurrency.code, asOfDate) as Array<{
    id: string;
    name: string;
    subtype: "bank" | "cash";
    bank_name: string | null;
    account_number_masked: string | null;
    currency_code: string;
    balance_minor: number;
  }>;

  const accounts: ForecastLiquidAccount[] = rawAccounts.map((a) => ({
    ...a,
    balance_minor: Number(a.balance_minor),
  }));

  const startingCashMinor = accounts.reduce((sum, a) => sum + a.balance_minor, 0);

  // 2. Open invoices and bills, and salaries still to be paid. The first two are from the aging reports: receipts, payments, credit and debit notes up to the
  // as-of date are off. From today on, a document dated ahead is money still to come or go, so it counts.
  const asOfTs = Date.parse(`${asOfDate}T00:00:00Z`);
  const aging = { includeFutureDated: asOfDate >= getBusinessTodayIso() };
  const dueIn = (dueDate: string) => {
    const daysFromAsOf = Math.floor((Date.parse(`${dueDate}T00:00:00Z`) - asOfTs) / 86_400_000);
    return { dueDate, daysFromAsOf, isOverdue: daysFromAsOf < 0 };
  };
  const openItems = (rows: AgingRow[]) =>
    rows
      .filter((row) => row.document_kind === "invoice" && row.foreign_open_minor > 0 && row.base_carrying_minor > 0)
      .map((row) => {
        return {
          row,
          item: {
            documentId: row.document_id,
            documentNumber: row.document_number,
            invoiceDate: row.document_date,
            ...dueIn(row.due_date),
            currencyCode: row.currency_code,
            foreignOpenMinor: row.foreign_open_minor,
            baseCarryingMinor: row.base_carrying_minor,
          },
        };
      })
      .sort((a, b) => a.item.dueDate.localeCompare(b.item.dueDate) || a.item.documentNumber.localeCompare(b.item.documentNumber));

  const inflows: ForecastInflowItem[] = openItems(getReceivablesAging(businessId, userId, asOfDate, aging).rows)
    .map(({ row, item }) => ({ ...item, customerId: row.party_id, customerName: row.party_name }));

  const outflows: ForecastOutflowItem[] = openItems(getPayablesAging(businessId, userId, asOfDate, aging).rows)
    .map(({ row, item }) => ({ ...item, supplierId: row.party_id, supplierName: row.party_name, supplierInvoiceNumber: row.supplier_number ?? "" }));
  for (const { period, dueOn, amountMinor } of salariesDueByMonth(sqlite, asOfDate, aging)) {
    outflows.push({
      href: `/b/${businessId}/payroll/payslips?month=${period}`, documentId: `salaries-${period}`, documentNumber: "", supplierId: "", supplierName: `Salaries, ${periodLabel(period)}`, supplierInvoiceNumber: "",
      invoiceDate: periodStart(period), ...dueIn(dueOn), currencyCode: baseCurrency.code, foreignOpenMinor: amountMinor, baseCarryingMinor: amountMinor,
    });
  }
  // 3. Money recorded with a date ahead: its invoice, bill or payslip is settled already, and it is not in today's cash yet.
  const ahead = aging.includeFutureDated ? movementsAfter(sqlite, asOfDate) : [];
  const movements = maySeePay(businessId, userId) ? ahead : onePayrollRow(ahead, (row) => ({ sourceType: row.sourceType, key: row.date }), (rows) => ({
    ...rows[0], id: `${PAYROLL_DAY}-${rows[0].date}`, description: PAYROLL_DAY_WORDS, sourceType: PAYROLL_DAY, sourceId: "", amountMinor: addMinor(rows.map((row) => row.amountMinor)),
  }));
  for (const { id, date, description, amountMinor, sourceType, sourceId } of movements) {
    const item = {
      href: sourceType === PAYROLL_DAY ? null : journalSourceHref(businessId, sourceType, sourceId) ?? `/b/${businessId}/accounting/journal/${id}`, documentId: id, documentNumber: "",
      invoiceDate: date, ...dueIn(date), currencyCode: baseCurrency.code, foreignOpenMinor: Math.abs(amountMinor), baseCarryingMinor: Math.abs(amountMinor),
    };
    if (amountMinor > 0) inflows.push({ ...item, customerId: "", customerName: description });
    else outflows.push({ ...item, supplierId: "", supplierName: description, supplierInvoiceNumber: "" });
  }
  inflows.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  outflows.sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  // 4. Construct Day-by-Day Timeline Ledger for the horizon
  // Day 0 captures overdue items + items due on asOfDate
  const dailyLedger: ForecastDayLedger[] = [];
  let runningCash = startingCashMinor;
  let minProjectedCash = startingCashMinor;
  let minProjectedDate = asOfDate;
  let firstDeficitDate: string | null = null;
  let deficitDaysCount = 0;

  for (let offset = 0; offset <= horizonDays; offset++) {
    const curDateTs = asOfTs + offset * 86_400_000;
    const curDateStr = new Date(curDateTs).toISOString().slice(0, 10);
    const isToday = offset === 0;

    let dayInflowsMinor = 0;
    let dayInflowCount = 0;
    let dayOutflowsMinor = 0;
    let dayOutflowCount = 0;

    if (isToday) {
      // Overdue items + items due on or before asOfDate
      for (const inf of inflows) {
        if (inf.daysFromAsOf <= 0) {
          dayInflowsMinor += inf.baseCarryingMinor;
          dayInflowCount += 1;
        }
      }
      for (const out of outflows) {
        if (out.daysFromAsOf <= 0) {
          dayOutflowsMinor += out.baseCarryingMinor;
          dayOutflowCount += 1;
        }
      }
    } else {
      // Items due specifically on this date
      for (const inf of inflows) {
        if (inf.dueDate === curDateStr) {
          dayInflowsMinor += inf.baseCarryingMinor;
          dayInflowCount += 1;
        }
      }
      for (const out of outflows) {
        if (out.dueDate === curDateStr) {
          dayOutflowsMinor += out.baseCarryingMinor;
          dayOutflowCount += 1;
        }
      }
    }

    const openingBalanceMinor = runningCash;
    const netChangeMinor = dayInflowsMinor - dayOutflowsMinor;
    const closingBalanceMinor = openingBalanceMinor + netChangeMinor;
    runningCash = closingBalanceMinor;

    const isDeficit = closingBalanceMinor < 0;
    if (isDeficit) {
      deficitDaysCount += 1;
      if (!firstDeficitDate) firstDeficitDate = curDateStr;
    }

    if (closingBalanceMinor < minProjectedCash) {
      minProjectedCash = closingBalanceMinor;
      minProjectedDate = curDateStr;
    }

    dailyLedger.push({
      date: curDateStr,
      dayOffset: offset,
      isToday,
      openingBalanceMinor,
      inflowsMinor: dayInflowsMinor,
      outflowsMinor: dayOutflowsMinor,
      netChangeMinor,
      closingBalanceMinor,
      isDeficit,
      inflowCount: dayInflowCount,
      outflowCount: dayOutflowCount,
    });
  }

  const overdue = (items: readonly { isOverdue: boolean; baseCarryingMinor: number }[]) => items.filter((item) => item.isOverdue).reduce((sum, item) => sum + item.baseCarryingMinor, 0);

  // Horizon-filtered totals
  const inHorizonInflows = inflows.filter((inf) => inf.daysFromAsOf <= horizonDays);
  const inHorizonOutflows = outflows.filter((out) => out.daysFromAsOf <= horizonDays);

  const totalInflowsMinor = inHorizonInflows.reduce((sum, inf) => sum + inf.baseCarryingMinor, 0);
  const totalOutflowsMinor = inHorizonOutflows.reduce((sum, out) => sum + out.baseCarryingMinor, 0);
  const netCashFlowMinor = totalInflowsMinor - totalOutflowsMinor;
  const projectedClosingCashMinor = startingCashMinor + netCashFlowMinor;

  let runwayStatus: "healthy" | "caution" | "deficit" = "healthy";
  if (minProjectedCash < 0) {
    runwayStatus = "deficit";
  } else if (minProjectedCash < startingCashMinor && (minProjectedCash < startingCashMinor * 0.25 || minProjectedCash < 500_000)) {
    // It goes down, to under 25% of starting cash or under 5,000 in base currency
    runwayStatus = "caution";
  }

  const summary: CashFlowForecastSummary = {
    asOfDate,
    horizonDays,
    baseCurrency: baseCurrency.code,
    startingCashMinor,
    totalInflowsMinor,
    totalOutflowsMinor,
    netCashFlowMinor,
    projectedClosingCashMinor,
    minimumProjectedCashMinor: minProjectedCash,
    minimumProjectedDate: minProjectedDate,
    deficitDaysCount,
    firstDeficitDate,
    runwayStatus,
    overdueInflowsMinor: overdue(inflows),
    overdueOutflowsMinor: overdue(outflows),
  };

  return {
    summary,
    accounts,
    dailyLedger,
    inflows,
    outflows,
  };
}

/** The next 30 days for the overview; null when the forecast cannot be worked out. */
export function getCashFlowForecastOverview(businessId: string, userId: string): CashFlowForecastOverview | null {
  try {
    const { summary, inflows, outflows } = getCashFlowForecast(businessId, userId, { horizonDays: 30 });
    return { summary, inflowCount: inflows.length, outflowCount: outflows.length };
  } catch {
    return null;
  }
}

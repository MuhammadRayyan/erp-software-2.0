import { DOCUMENT_NUMBER_SQL } from "@/modules/accounting/services/document-number-sql";
import { LINE_WORDS_SQL } from "@/modules/accounting/services/journal-words-sql";
import { maySeePay, onePayrollRow, PAYROLL_DAY } from "@/modules/accounting/services/payroll-privacy";
import { addMinor, sumMinorRatios } from "@/modules/accounting/calculations/money";
import { getPayablesAging, getReceivablesAging, openInvoicesToday } from "./aging-service";
import { listCashAllocations, movedMoneySql, type CashAllocationRow } from "./cash-basis";
import { getBusinessDb } from "@/core/db/business";
import { formatDate, getBusinessTodayIso } from "@/core/format";
import { sectionOfAccount } from "@/modules/accounting/chart-layout";
import { getChartLayout } from "@/modules/accounting/services/account-group-service";
import { listAccounts } from "@/modules/accounting/services/account-service";
import { financialYearOf } from "@/core/financial-year";
import { addDaysIso, addMonthsIso, validIsoDate } from "@/core/dates";
import { endsToday, STANDING_ENTRIES_SQL } from "./later-entries";
import { reportEnd, type ComparativePeriodSpec } from "./report-periods";
import { otherCurrenciesOn } from "@/modules/currency/currency";
import {
  appendSummaryLine,
  buildSummarySection,
  isSummaryAccountVisible,
  type OverviewSummary,
  type SummaryAccountType,
  type SummaryLink,
  type SummaryRow,
} from "./overview-summary";

export type LedgerFilters = {
  dateFrom?: string;
  dateTo?: string;
  accountId?: string;
  customerId?: string;
  supplierId?: string;
  projectId?: string;
};

/** The filters in the ledger's address: one field for customers and suppliers (`party=customer:<id>`); older links and saved views have `customerId`. */
export function ledgerFilters(query: LedgerFilters & { party?: string }): LedgerFilters & { party: string } {
  const [kind, id] = (query.party ?? "").split(/:(.*)/s);
  const customerId = kind === "customer" ? id : query.party ? undefined : query.customerId;
  const supplierId = kind === "supplier" ? id : query.party ? undefined : query.supplierId;
  return {
    dateFrom: query.dateFrom, dateTo: query.dateTo, accountId: query.accountId, projectId: query.projectId, customerId, supplierId,
    party: customerId ? `customer:${customerId}` : supplierId ? `supplier:${supplierId}` : "",
  };
}

/**
 * Who an entry is with. Often only its receivable or payable line says so, and
 * its other lines are about the same customer or supplier. An entry with
 * several, and a revaluation, say it line by line.
 */
const ENTRY_PARTIES_CTE = `entry_parties AS MATERIALIZED (
  SELECT journal_entry_id, MIN(customer_id) AS customer_id, MIN(supplier_id) AS supplier_id FROM journal_lines
  WHERE (customer_id IS NOT NULL OR supplier_id IS NOT NULL)
    AND journal_entry_id NOT IN (SELECT id FROM journal_entries WHERE source_type GLOB 'fx_revaluation*')
  GROUP BY journal_entry_id HAVING COUNT(DISTINCT COALESCE(customer_id, supplier_id)) = 1
)`;
const LINE_CUSTOMER_SQL = "CASE WHEN jl.customer_id IS NULL AND jl.supplier_id IS NULL THEN ep.customer_id ELSE jl.customer_id END";
const LINE_SUPPLIER_SQL = "CASE WHEN jl.customer_id IS NULL AND jl.supplier_id IS NULL THEN ep.supplier_id ELSE jl.supplier_id END";

/** The lines `jl` of entries `je` on accounts `a` that the filters leave; their dates apart. */
function ledgerScope(filters: LedgerFilters) {
  const conditions = ["je.status = 'posted'"];
  const params: Record<string, string> = {};
  const only = (sql: string, name: string, value?: string) => { if (value) { conditions.push(`${sql} = @${name}`); params[name] = value; } };
  only("a.id", "accountId", filters.accountId);
  only(LINE_CUSTOMER_SQL, "customerId", filters.customerId);
  only(LINE_SUPPLIER_SQL, "supplierId", filters.supplierId);
  only("jl.project_id", "projectId", filters.projectId);
  return {
    params,
    where: conditions.join(" AND "),
    from: `FROM journal_lines jl
      INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
      INNER JOIN accounts a ON a.id = jl.account_id
      LEFT JOIN entry_parties ep ON ep.journal_entry_id = je.id`,
  };
}

/** Each account's balance before `dateFrom`, positive on the account's own side. Empty without a start date. */
export function getLedgerOpenings(businessId: string, userId: string, filters: LedgerFilters): Map<string, number> {
  const dateFrom = validIsoDate(filters.dateFrom);
  if (!dateFrom) return new Map();
  const { from, where, params } = ledgerScope(filters);
  const rows = getBusinessDb(businessId, userId).sqlite.prepare(`
    WITH ${ENTRY_PARTIES_CTE}
    SELECT a.id, CASE WHEN a.type IN ('asset', 'expense')
      THEN SUM(jl.debit_minor - jl.credit_minor) ELSE SUM(jl.credit_minor - jl.debit_minor) END AS balance
    ${from} WHERE ${where} AND je.date < @dateFrom
    GROUP BY a.id
  `).all({ ...params, dateFrom }) as { id: string; balance: number }[];
  return new Map(rows.map((row) => [row.id, row.balance]));
}

export type LedgerRow = {
  journal_entry_id: string;
  entry_number: string;
  date: string;
  source_type: string;
  source_id: string;
  position: number;
  description: string;
  debit_minor: number;
  credit_minor: number;
  /** The number of the document that was posted. */
  reference: string | null;
  account_id: string;
  account_name: string;
  account_type: "asset" | "liability" | "equity" | "income" | "expense";
  /** The customer or supplier, or the name typed on other money. */
  party_name: string | null;
};

/** Payroll of a day on an account in one line, for whoever may not see what each person earns. */
const payrollOfADay = (rows: LedgerRow[]): LedgerRow => ({
  ...rows[0], journal_entry_id: `${PAYROLL_DAY}-${rows[0].date}`, entry_number: "", source_type: PAYROLL_DAY, source_id: "", position: 0,
  description: "", reference: null, party_name: null,
  debit_minor: addMinor(rows.map((row) => row.debit_minor)), credit_minor: addMinor(rows.map((row) => row.credit_minor)),
});

/** The lines of the ledger by date, up to today without an end date; `only`: of these entries. */
export function getGeneralLedger(businessId: string, userId: string, filters: LedgerFilters, only?: ReadonlySet<string>) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const { from, where, params } = ledgerScope(filters);
  const opening = getLedgerOpenings(businessId, userId, filters);
  const all = sqlite
    .prepare(`
      WITH ${ENTRY_PARTIES_CTE}
      SELECT je.id AS journal_entry_id, je.entry_number, je.date, je.source_type,
             je.source_id, jl.position, ${LINE_WORDS_SQL} AS description, jl.debit_minor,
             jl.credit_minor, ${DOCUMENT_NUMBER_SQL} AS reference, a.id AS account_id, a.name AS account_name, a.type AS account_type,
             COALESCE(c.name, s.name, NULLIF(TRIM(bt.contact_name), '')) AS party_name
      ${from}
      LEFT JOIN customers c ON c.id = ${LINE_CUSTOMER_SQL}
      LEFT JOIN suppliers s ON s.id = ${LINE_SUPPLIER_SQL}
      LEFT JOIN bank_transactions bt ON je.source_type IN ('bank_transaction', 'bank_transaction_void') AND bt.id = je.source_id
      WHERE ${where} AND je.date >= @dateFrom AND je.date <= @dateTo
      ORDER BY je.date, je.entry_number, jl.position
    `)
    .all({ ...params, dateFrom: validIsoDate(filters.dateFrom) ?? "0000-01-01", dateTo: reportEnd(filters.dateTo, filters.dateFrom) }) as LedgerRow[];
  const asked = only ? all.filter((row) => only.has(row.journal_entry_id)) : all;
  // Put together before the balances are worked out: a balance in between would tell the amounts.
  const rows = maySeePay(businessId, userId) ? asked
    : onePayrollRow(asked, (row) => ({ sourceType: row.source_type, key: `${row.date}:${row.account_id}` }), payrollOfADay);
  const running = new Map(opening);
  return rows.map((row) => {
    const naturalDebit = row.account_type === "asset" || row.account_type === "expense";
    const movement = naturalDebit
      ? row.debit_minor - row.credit_minor
      : row.credit_minor - row.debit_minor;
    const balanceMinor = (running.get(row.account_id) ?? 0) + movement;
    running.set(row.account_id, balanceMinor);
    return {
      ...row,
      openingBalanceMinor: opening.get(row.account_id) ?? 0,
      balanceMinor,
    };
  });
}

/**
 * The ledger account by account, in the chart's order: what was brought
 * forward, the entries, and the balance they leave; also accounts that only
 * carry a balance, and the one that was asked for.
 */
export function getLedgerByAccount(businessId: string, userId: string, filters: LedgerFilters) {
  const byAccount = Map.groupBy(getGeneralLedger(businessId, userId, filters), (row) => row.account_id);
  const openings = getLedgerOpenings(businessId, userId, filters);
  const asked = validIsoDate(filters.dateFrom) ? filters.accountId : undefined;
  return listAccounts(businessId, userId)
    .filter((account) => byAccount.has(account.id) || openings.get(account.id) || account.id === asked)
    .map((account) => {
      const entries = byAccount.get(account.id) ?? [];
      const openingMinor = openings.get(account.id) ?? 0;
      return {
        id: account.id, name: account.name, openingMinor, entries,
        debitMinor: addMinor(entries.map((entry) => entry.debit_minor)), creditMinor: addMinor(entries.map((entry) => entry.credit_minor)),
        closingMinor: entries.at(-1)?.balanceMinor ?? openingMinor,
      };
    });
}

/** The entries the ledger leaves out because they are dated after today; 0 when another end was chosen. */
export function countLaterLedgerEntries(businessId: string, userId: string, filters: LedgerFilters): number {
  if (!endsToday(filters)) return 0;
  const { from, where, params } = ledgerScope(filters);
  return getBusinessDb(businessId, userId).sqlite.prepare(`
    WITH ${ENTRY_PARTIES_CTE} SELECT COUNT(DISTINCT je.id) ${from} WHERE ${where} AND je.date > @today AND ${STANDING_ENTRIES_SQL}
  `).pluck().get({ ...params, today: getBusinessTodayIso() }) as number;
}

/** The document's number and the customer or supplier of some entries. */
export function describeEntries(businessId: string, userId: string, entryIds: readonly string[]) {
  const rows = getBusinessDb(businessId, userId).sqlite.prepare(`
    WITH ${ENTRY_PARTIES_CTE}
    SELECT je.id, MAX(${DOCUMENT_NUMBER_SQL}) AS number, MAX(COALESCE(c.name, s.name, NULLIF(TRIM(bt.contact_name), ''))) AS name
    FROM journal_entries je
    INNER JOIN journal_lines jl ON jl.journal_entry_id = je.id
    LEFT JOIN entry_parties ep ON ep.journal_entry_id = je.id
    LEFT JOIN customers c ON c.id = ep.customer_id
    LEFT JOIN suppliers s ON s.id = ep.supplier_id
    LEFT JOIN bank_transactions bt ON je.source_type IN ('bank_transaction', 'bank_transaction_void') AND bt.id = je.source_id
    WHERE je.id IN (SELECT value FROM json_each(?)) GROUP BY je.id
  `).all(JSON.stringify(entryIds)) as { id: string; number: string | null; name: string | null }[];
  return new Map(rows.map((row) => [row.id, row]));
}

/** What a ledger line says beside the document's number: who, and what was typed. Words that only repeat the number are left out. */
export function ledgerWords(row: Pick<LedgerRow, "party_name" | "description" | "reference">) {
  const repeats = Boolean(row.reference && row.description.trim().toLowerCase().endsWith(row.reference.toLowerCase()));
  return { name: row.party_name, words: repeats ? null : row.description || null };
}

export function getTrialBalance(businessId: string, userId: string, throughDate?: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const date = reportEnd(throughDate);
  const rows = sqlite
    .prepare(`
      SELECT a.id, a.name, a.type, a.subtype,
             COALESCE(SUM(CASE WHEN je.id IS NOT NULL THEN jl.debit_minor ELSE 0 END), 0)
               AS debit_total,
             COALESCE(SUM(CASE WHEN je.id IS NOT NULL THEN jl.credit_minor ELSE 0 END), 0)
               AS credit_total
      FROM accounts a
      LEFT JOIN journal_lines jl ON jl.account_id = a.id
      LEFT JOIN journal_entries je
        ON je.id = jl.journal_entry_id AND je.status = 'posted' AND je.date <= ?
      GROUP BY a.id
      ORDER BY a.name`)
    .all(date) as {
      id: string;
      name: string;
      type: string;
      subtype: string;
      debit_total: number;
      credit_total: number;
    }[];
  const accounts = rows
    .map((row) => {
      const net = row.debit_total - row.credit_total;
      return {
        ...row,
        debitMinor: net > 0 ? net : 0,
        creditMinor: net < 0 ? -net : 0,
      };
    })
    .filter((row) => row.debitMinor !== 0 || row.creditMinor !== 0);
  return {
    accounts,
    debitMinor: accounts.reduce((sum, row) => sum + row.debitMinor, 0),
    creditMinor: accounts.reduce((sum, row) => sum + row.creditMinor, 0),
  };
}

/**
 * Open sales invoices, aged from `asOfDate`. Without a date every open invoice
 * is listed (aged from business today). See aging-service for the full report.
 */
export function getAccountsReceivable(businessId: string, userId: string, asOfDate?: string) {
  return getReceivablesAging(businessId, userId, asOfDate, { includeFutureDated: !asOfDate }).rows
    .filter((row) => row.document_kind === "invoice" && row.foreign_open_minor > 0)
    .map((row) => ({ ...row, customer_id: row.party_id, customer_name: row.party_name }));
}

/**
 * Open purchase invoices, aged from `asOfDate`. Without a date every open
 * invoice is listed (aged from business today). See aging-service for the full report.
 */
export function getAccountsPayable(businessId: string, userId: string, asOfDate?: string) {
  return getPayablesAging(businessId, userId, asOfDate, { includeFutureDated: !asOfDate }).rows
    .filter((row) => row.document_kind === "invoice" && row.foreign_open_minor > 0)
    .map((row) => ({ ...row, supplier_id: row.party_id, supplier_name: row.party_name }));
}

/** Bank and cash at the end of today: money dated ahead has not moved yet. */
export function getBankBalance(businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const row = sqlite
    .prepare(`
      SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) AS balance_minor
      FROM journal_lines jl
      INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
      INNER JOIN accounts a ON a.id = jl.account_id
      WHERE a.subtype IN ('bank', 'cash') AND je.date <= ?
    `)
    .get(getBusinessTodayIso()) as { balance_minor: number };
  return row.balance_minor;
}

export type MonthlyFinancialTrend = {
  month: string;
  label: string;
  revenueMinor: number;
  expensesMinor: number;
  netIncomeMinor: number;
};

export type ReceivablesAgingSummary = {
  currentMinor: number;
  currentCount: number;
  days30Minor: number;
  days30Count: number;
  days60Minor: number;
  days60Count: number;
  days60PlusMinor: number;
  days60PlusCount: number;
  totalMinor: number;
  totalCount: number;
};

export function getMonthlyFinancialTrend(
  businessId: string,
  userId: string,
  monthsCount = 6,
): MonthlyFinancialTrend[] {
  const { sqlite } = getBusinessDb(businessId, userId);

  // Up to today: what is dated ahead in this month waits, as in the profit and loss.
  const today = getBusinessTodayIso();
  const months = Array.from({ length: monthsCount }, (_, index) => {
    const first = addMonthsIso(`${today.slice(0, 7)}-01`, index + 1 - monthsCount);
    return { key: first.slice(0, 7), label: formatDate(first, { month: "short", year: "numeric" }) };
  });

  const rows = sqlite
    .prepare(`
      SELECT 
        a.type,
        substr(je.date, 1, 7) AS month,
        COALESCE(SUM(CASE WHEN a.type = 'income' THEN jl.credit_minor - jl.debit_minor ELSE jl.debit_minor - jl.credit_minor END), 0) AS net_minor
      FROM accounts a
      INNER JOIN journal_lines jl ON a.id = jl.account_id
      INNER JOIN journal_entries je ON jl.journal_entry_id = je.id AND je.status = 'posted'
      WHERE a.type IN ('income', 'expense') AND je.date >= ? AND je.date <= ?
      GROUP BY a.type, substr(je.date, 1, 7)
    `)
    .all(`${months[0].key}-01`, today) as { type: string; month: string; net_minor: number }[];

  const incomeMap = new Map<string, number>();
  const expenseMap = new Map<string, number>();

  for (const r of rows) {
    if (r.type === "income") incomeMap.set(r.month, r.net_minor);
    else if (r.type === "expense") expenseMap.set(r.month, r.net_minor);
  }

  return months.map((m) => {
    // Real figures: a month whose credit notes exceed its sales is negative.
    const revenueMinor = incomeMap.get(m.key) ?? 0;
    const expensesMinor = expenseMap.get(m.key) ?? 0;
    const netIncomeMinor = revenueMinor - expensesMinor;
    return {
      month: m.key,
      label: m.label,
      revenueMinor,
      expensesMinor,
      netIncomeMinor,
    };
  });
}

/** The open invoices of the receivables ageing today, by how long they are overdue. */
export function getReceivablesAgingSummary(businessId: string, userId: string): ReceivablesAgingSummary {
  const open = openInvoicesToday(businessId, userId);
  const bucket = (from: number, to: number) => {
    const rows = open.filter((row) => row.age_days >= from && row.age_days <= to);
    return [addMinor(rows.map((row) => row.base_carrying_minor)), rows.length] as const;
  };
  const [currentMinor, currentCount] = bucket(0, 0);
  const [days30Minor, days30Count] = bucket(1, 30);
  const [days60Minor, days60Count] = bucket(31, 60);
  const [days60PlusMinor, days60PlusCount] = bucket(61, Infinity);
  return {
    currentMinor, currentCount, days30Minor, days30Count, days60Minor, days60Count, days60PlusMinor, days60PlusCount,
    totalMinor: addMinor(open.map((row) => row.base_carrying_minor)), totalCount: open.length,
  };
}

function cashAllocationTotals(rows: CashAllocationRow[], side: "debit_total" | "credit_total") {
  const groups = new Map<string, CashAllocationRow[]>();
  for (const row of rows) {
    const group = groups.get(row.id);
    if (group) group.push(row); else groups.set(row.id, [row]);
  }
  return [...groups.values()].map(group => ({ id: group[0].id, name: group[0].name, type: group[0].type, subtype: group[0].subtype,
    debit_total: side === "debit_total" ? sumMinorRatios(group) : 0,
    credit_total: side === "credit_total" ? sumMinorRatios(group) : 0,
  }));
}

export function getProfitAndLoss(
  businessId: string,
  userId: string,
  fromDate?: string,
  toDate?: string,
  basis: "accrual" | "cash" = "accrual",
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const from = validIsoDate(fromDate) ?? "0000-01-01";
  const to = reportEnd(toDate, fromDate);

  if (basis === "cash") {
    // 1. Direct cash receipts/payments & manual entries touching bank/cash
    const directRows = sqlite
      .prepare(`
        SELECT a.id, a.name, a.type, a.subtype,
               COALESCE(SUM(jl.debit_minor), 0) AS debit_total,
               COALESCE(SUM(jl.credit_minor), 0) AS credit_total
        FROM accounts a
        INNER JOIN journal_lines jl ON a.id = jl.account_id
        INNER JOIN journal_entries je ON jl.journal_entry_id = je.id
          AND je.status = 'posted'
          AND je.date >= ? AND je.date <= ?
          AND je.source_type NOT IN ('sales_invoice', 'purchase_invoice')
          AND EXISTS (
            SELECT 1 FROM journal_lines jl_cash
            INNER JOIN accounts a_cash ON a_cash.id = jl_cash.account_id
            WHERE jl_cash.journal_entry_id = je.id AND ${movedMoneySql("a_cash")}
          )
        WHERE a.type IN ('income', 'expense')
        GROUP BY a.id
      `)
      .all(from, to) as {
        id: string;
        name: string;
        type: string;
        subtype: string;
        debit_total: number;
        credit_total: number;
      }[];

    // 2–5. Documents settled in cash, spread over their lines (cash-basis.ts)
    const settledRows = listCashAllocations(sqlite, from, to).flatMap(({ side, rows }) => cashAllocationTotals(rows, side));

    const map = new Map<string, { id: string; name: string; type: string; subtype: string; debit_total: number; credit_total: number }>();
    for (const r of [...directRows, ...settledRows]) {
      const existing = map.get(r.id);
      if (existing) {
        existing.debit_total = addMinor([existing.debit_total, r.debit_total]);
        existing.credit_total = addMinor([existing.credit_total, r.credit_total]);
      } else {
        map.set(r.id, { ...r });
      }
    }

    return Array.from(map.values()).map((r) => {
      const net_minor = r.type === "income"
        ? Math.round(r.credit_total - r.debit_total)
        : Math.round(r.debit_total - r.credit_total);
      return { ...r, net_minor };
    }).filter((r) => r.net_minor !== 0);
  }

  // Accrual basis (default)
  const rows = sqlite
    .prepare(`
      SELECT a.id, a.name, a.type, a.subtype,
             COALESCE(SUM(CASE WHEN je.id IS NOT NULL THEN jl.debit_minor ELSE 0 END), 0)
               AS debit_total,
             COALESCE(SUM(CASE WHEN je.id IS NOT NULL THEN jl.credit_minor ELSE 0 END), 0)
               AS credit_total
      FROM accounts a
      LEFT JOIN journal_lines jl ON a.id = jl.account_id
      LEFT JOIN journal_entries je ON jl.journal_entry_id = je.id
        AND je.status = 'posted'
        AND je.date >= ? AND je.date <= ?
      WHERE a.type IN ('income', 'expense')
      GROUP BY a.id
      ORDER BY a.type DESC, a.name
    `).all(from, to) as {
      id: string;
      name: string;
      type: string;
      subtype: string;
      debit_total: number;
      credit_total: number;
    }[];
    
  return rows.map((r) => {
    const net_minor = r.type === 'income' 
      ? r.credit_total - r.debit_total 
      : r.debit_total - r.credit_total;
    return { ...r, net_minor };
  }).filter(r => r.net_minor !== 0);
}

export type ComparativePnlRow = {
  id: string;
  name: string;
  type: string;
  subtype: string;
  amountsMinor: number[];
  varianceMinor: number | null;
  variancePercent: number | null;
};

export type ComparativeBalanceSheetRow = {
  id: string;
  name: string;
  type: string;
  subtype: string;
  amountsMinor: number[];
  varianceMinor: number | null;
  variancePercent: number | null;
  /**
   * Set on a presentation line that is not a ledger account: credit balances
   * of customers moved out of Accounts Receivable ("customer"), or debit
   * balances of suppliers moved out of Accounts Payable ("supplier").
   */
  reclassifiedFrom?: "customer" | "supplier";
  /** The report that lists what the line is made of, with the same total: receivables, payables, and the two lines above. */
  ageing?: "accounts-receivable" | "accounts-payable";
};

export function computeVariance(currentMinor: number, priorMinor: number | undefined): {
  varianceMinor: number | null;
  variancePercent: number | null;
} {
  if (priorMinor === undefined) return { varianceMinor: null, variancePercent: null };
  const varianceMinor = currentMinor - priorMinor;
  const variancePercent =
    priorMinor === 0
      ? currentMinor === 0
        ? 0
        : null
      : Number((((currentMinor - priorMinor) / Math.abs(priorMinor)) * 100).toFixed(1));
  return { varianceMinor, variancePercent };
}

export function getComparativeProfitAndLoss(
  businessId: string,
  userId: string,
  periods: ComparativePeriodSpec[],
  basis: "accrual" | "cash" = "accrual",
): ComparativePnlRow[] {
  const periodResults = periods.map((p) => getProfitAndLoss(businessId, userId, p.dateFrom, p.dateTo, basis));
  const accountMap = new Map<string, { id: string; name: string; type: string; subtype: string; amountsMinor: number[] }>();

  periodResults.forEach((rows, idx) => {
    for (const r of rows) {
      let entry = accountMap.get(r.id);
      if (!entry) {
        entry = {
          id: r.id,
          name: r.name,
          type: r.type,
          subtype: r.subtype,
          amountsMinor: new Array(periods.length).fill(0),
        };
        accountMap.set(r.id, entry);
      }
      entry.amountsMinor[idx] = r.net_minor;
    }
  });

  return Array.from(accountMap.values())
    .sort((a, b) => b.type.localeCompare(a.type) || a.name.localeCompare(b.name))
    .map((entry) => {
      const hasComparison = periods.length === 2;
      const { varianceMinor, variancePercent } = hasComparison
        ? computeVariance(entry.amountsMinor[0], entry.amountsMinor[1])
        : { varianceMinor: null, variancePercent: null };
      return { ...entry, varianceMinor, variancePercent };
    });
}

/**
 * Sum of the balances that sit on the wrong side of a control account for
 * their party, as a positive amount: customers with a net credit in Accounts
 * Receivable, or suppliers with a net debit in Accounts Payable.
 */
function partyBalancesAgainstControl(
  sqlite: ReturnType<typeof getBusinessDb>["sqlite"],
  controlAccountId: string,
  party: "customer" | "supplier",
  throughDate?: string,
) {
  const column = party === "customer" ? "customer_id" : "supplier_id";
  const sign = party === "customer" ? -1 : 1;
  const row = sqlite.prepare(`
    SELECT COALESCE(SUM(balance), 0) AS total FROM (
      SELECT ${sign} * SUM(jl.debit_minor - jl.credit_minor) AS balance
      FROM journal_lines jl
      INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted' AND je.date <= ?
      WHERE jl.account_id = ? AND jl.${column} IS NOT NULL
      GROUP BY jl.${column}
    ) WHERE balance > 0
  `).get(reportEnd(throughDate), controlAccountId) as { total: number };
  return row.total;
}

/** One line of profit on the balance sheet: its amounts, and the days each column adds up (none before the first entry). */
export type ProfitLine = { key: "profit-earlier-years" | "profit-this-year"; name: string; amountsMinor: number[]; periods: { dateFrom?: string; dateTo: string }[] };

/**
 * All profit to date on two lines, split where the financial year of each
 * column's day begins. Together they are what the ledger's income and costs
 * come to, so the balance sheet's total does not depend on the split.
 */
function profitLines(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], startMonth: number, days: readonly string[], profitMinor: readonly number[]): ProfitLine[] {
  const before = sqlite.prepare(`
    SELECT COALESCE(SUM(jl.credit_minor - jl.debit_minor), 0) FROM journal_lines jl
    INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted' AND je.date < ?
    INNER JOIN accounts a ON a.id = jl.account_id AND a.type IN ('income', 'expense')
  `).pluck();
  const starts = days.map((day) => financialYearOf(day, startMonth).from);
  const earlier = starts.map((start) => before.get(start) as number);
  return [
    { key: "profit-earlier-years", name: "Profit of earlier years", amountsMinor: earlier, periods: starts.map((start) => ({ dateTo: addDaysIso(start, -1) })) },
    { key: "profit-this-year", name: "Profit this year", amountsMinor: profitMinor.map((minor, idx) => addMinor([minor, -earlier[idx]])), periods: days.map((day, idx) => ({ dateFrom: starts[idx], dateTo: day })) },
  ];
}

export function getComparativeBalanceSheet(
  businessId: string,
  userId: string,
  dates: Array<{ label: string; throughDate?: string }>,
): {
  accounts: ComparativeBalanceSheetRow[];
  /** All profit to date: the sum of `profit`. */
  retainedEarningsMinor: number[];
  profit: ProfitLine[];
} {
  const snapshots = dates.map((d) => getTrialBalance(businessId, userId, d.throughDate));
  const accountMap = new Map<string, { id: string; name: string; type: string; subtype: string; amountsMinor: number[] }>();
  const retainedEarningsMinor = new Array(dates.length).fill(0);

  snapshots.forEach((tb, idx) => {
    let incomeNet = 0;
    let expenseNet = 0;
    for (const r of tb.accounts) {
      if (r.type === "income") {
        incomeNet += r.credit_total - r.debit_total;
        continue;
      }
      if (r.type === "expense") {
        expenseNet += r.debit_total - r.credit_total;
        continue;
      }
      const normalDebit = r.type === "asset";
      const net = normalDebit ? r.debit_total - r.credit_total : r.credit_total - r.debit_total;
      if (net === 0) continue;
      let entry = accountMap.get(r.id);
      if (!entry) {
        entry = {
          id: r.id,
          name: r.name,
          type: r.type,
          subtype: r.subtype,
          amountsMinor: new Array(dates.length).fill(0),
        };
        accountMap.set(r.id, entry);
      }
      entry.amountsMinor[idx] = net;
    }
    retainedEarningsMinor[idx] = incomeNet - expenseNet;
  });

  // Customers who paid more than they owe are owed money (a liability), and
  // suppliers paid in advance owe us (an asset): show them gross instead of
  // netting them inside Accounts Receivable / Payable (IAS 1.32).
  const { sqlite, business } = getBusinessDb(businessId, userId);
  const control = sqlite.prepare(`
    SELECT accounts_receivable_account_id AS ar, accounts_payable_account_id AS ap
    FROM business_accounting_settings WHERE id = 'default'
  `).get() as { ar: string | null; ap: string | null } | undefined;
  const reclassLines: ComparativeBalanceSheetRow[] = [];
  const addReclass = (
    controlAccountId: string | null | undefined,
    party: "customer" | "supplier",
    line: { id: string; name: string; type: "asset" | "liability"; subtype: string },
  ) => {
    if (!controlAccountId) return;
    const amounts = dates.map((d) => partyBalancesAgainstControl(sqlite, controlAccountId, party, d.throughDate));
    if (amounts.every((amount) => amount === 0)) return;
    let controlEntry = accountMap.get(controlAccountId);
    if (!controlEntry) {
      const account = sqlite.prepare("SELECT id, name, type, subtype FROM accounts WHERE id = ?").get(controlAccountId) as { id: string; name: string; type: string; subtype: string } | undefined;
      if (!account) return;
      controlEntry = { ...account, amountsMinor: new Array(dates.length).fill(0) };
      accountMap.set(controlAccountId, controlEntry);
    }
    amounts.forEach((amount, idx) => { controlEntry!.amountsMinor[idx] += amount; });
    reclassLines.push({ ...line, amountsMinor: amounts, varianceMinor: null, variancePercent: null, reclassifiedFrom: party });
  };
  addReclass(control?.ar, "customer", { id: "reclass:customer-credits", name: "Customer credits", type: "liability", subtype: "current_liability" });
  addReclass(control?.ap, "supplier", { id: "reclass:supplier-advances", name: "Supplier advances", type: "asset", subtype: "current_asset" });

  const accounts = [...Array.from(accountMap.values()), ...reclassLines]
    .sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name))
    .map((entry) => {
      const hasComparison = dates.length === 2;
      const { varianceMinor, variancePercent } = hasComparison
        ? computeVariance(entry.amountsMinor[0], entry.amountsMinor[1])
        : { varianceMinor: null, variancePercent: null };
      const ageing = entry.id === control?.ar || entry.id === "reclass:customer-credits" ? "accounts-receivable" as const
        : entry.id === control?.ap || entry.id === "reclass:supplier-advances" ? "accounts-payable" as const : undefined;
      return { ...entry, varianceMinor, variancePercent, ...(ageing ? { ageing } : {}) };
    });

  return { accounts, retainedEarningsMinor, profit: profitLines(sqlite, business.financialYearStartMonth, dates.map((d) => reportEnd(d.throughDate)), retainedEarningsMinor) };
}

/**
 * The Overview's financial summary: the balance sheet as at `to` (the Balance
 * sheet report's figures, with its customer-credit and supplier-advance lines)
 * and the accrual profit and loss from `from` to `to`, listing accounts even at
 * zero (see isSummaryAccountVisible). No `to` means everything posted; no
 * `from`, since the first entry. Amounts are in the base currency.
 */
export function getOverviewSummary(
  businessId: string,
  userId: string,
  period: { from?: string; to?: string },
): OverviewSummary {
  const from = validIsoDate(period.from);
  const to = validIsoDate(period.to);
  const { sqlite } = getBusinessDb(businessId, userId);
  // No end date means "as of today": entries dated in the future stay out, as in the reports the figures open.
  const asOf = to ?? getBusinessTodayIso();
  const balanceSheet = getComparativeBalanceSheet(businessId, userId, [{ label: "Overview", throughDate: asOf }]);
  const balances = new Map(balanceSheet.accounts.map((row) => [row.id, row.amountsMinor[0]]));
  const movements = new Map(getProfitAndLoss(businessId, userId, from, asOf, "accrual").map((row) => [row.id, row.net_minor]));

  const settings = (sqlite.prepare(`
    SELECT accounts_receivable_account_id AS ar, accounts_payable_account_id AS ap,
      vat_output_account_id AS vat_output, input_vat_account_id AS input_vat,
      default_sales_account_id AS sales, default_cost_of_sales_account_id AS cost_of_sales,
      default_purchase_expense_account_id AS purchases, default_bank_account_id AS bank,
      default_inventory_asset_account_id AS inventory, inventory_adjustment_account_id AS inventory_adjustment,
      pdc_receivable_account_id AS pdc_receivable, pdc_payable_account_id AS pdc_payable,
      realized_fx_gain_account_id AS fx_gain, realized_fx_loss_account_id AS fx_loss,
      unrealized_fx_account_id AS fx_unrealized
    FROM business_accounting_settings WHERE id = 'default'
  `).get() ?? {}) as Record<string, string | null>;
  const exists = (sql: string) => Boolean(sqlite.prepare(sql).get());
  const ids = (...values: Array<string | null | undefined>) => values.filter((value): value is string => Boolean(value));

  const core = new Set(ids(settings.ar, settings.ap, settings.vat_output, settings.input_vat, settings.sales,
    settings.cost_of_sales, settings.purchases, settings.bank));
  // System accounts that belong to a feature, and whether that feature is set up.
  const featureInUse = new Map<string, boolean>();
  const tie = (accountIds: string[], inUse: boolean) => accountIds.forEach((id) => featureInUse.set(id, inUse));
  tie(ids(settings.inventory, settings.inventory_adjustment,
    ...(sqlite.prepare("SELECT DISTINCT inventory_asset_account_id AS id FROM inventory_items").all() as { id: string }[]).map((row) => row.id)),
  exists("SELECT 1 FROM inventory_items LIMIT 1"));
  tie(ids(settings.pdc_receivable, settings.pdc_payable), exists("SELECT 1 FROM post_dated_cheques LIMIT 1"));
  // New businesses have USD, EUR and JPY switched on, so foreign currency is in
  // use once a bank account, customer or supplier works in one.
  const otherCurrencies = otherCurrenciesOn(sqlite);
  const exchangeAccounts = ids(settings.fx_gain, settings.fx_loss, settings.fx_unrealized);
  tie(exchangeAccounts, otherCurrencies && exists(`
    SELECT 1 FROM currencies base WHERE base.is_base = 1 AND (
      EXISTS (SELECT 1 FROM bank_accounts WHERE currency_code <> base.code)
      OR EXISTS (SELECT 1 FROM customers WHERE default_currency_code <> base.code)
      OR EXISTS (SELECT 1 FROM suppliers WHERE default_currency_code <> base.code))
  `));
  tie(ids("acct-payroll-payable-2200",
    ...(sqlite.prepare("SELECT DISTINCT account_id AS id FROM payslip_items").all() as { id: string }[]).map((row) => row.id)),
  exists("SELECT 1 FROM employees LIMIT 1"));
  const withActivity = new Set((sqlite.prepare(`
    SELECT DISTINCT jl.account_id AS id FROM journal_lines jl
    INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
  `).all() as { id: string }[]).map((row) => row.id));

  const accounts = sqlite.prepare("SELECT id, name, type, subtype, is_system, is_active FROM accounts").all() as {
    id: string; name: string; type: SummaryAccountType; subtype: string; is_system: number; is_active: number;
  }[];
  const rows: SummaryRow[] = [];
  for (const account of accounts) {
    const onBalanceSheet = account.type === "asset" || account.type === "liability" || account.type === "equity";
    const amountMinor = (onBalanceSheet ? balances.get(account.id) : movements.get(account.id)) ?? 0;
    const role = core.has(account.id) || account.subtype === "bank" || account.subtype === "cash"
      ? "core"
      : account.is_system ? "feature" : "user";
    if (!isSummaryAccountVisible({
      role,
      isActive: Boolean(account.is_active),
      featureInUse: featureInUse.get(account.id) ?? false,
      hasActivity: withActivity.has(account.id) && (otherCurrencies || !exchangeAccounts.includes(account.id)),
      amountMinor,
    })) continue;
    const link: SummaryLink = account.id === settings.ar ? { kind: "receivables" }
      : account.id === settings.ap ? { kind: "payables" }
      : account.id === settings.vat_output ? { kind: "vat" }
      : { kind: "account", accountId: account.id, scope: onBalanceSheet ? "balance" : "period" };
    rows.push({ key: account.id, name: account.name, type: account.type, subtype: account.subtype, amountMinor, link });
  }
  for (const line of balanceSheet.accounts) {
    if (!line.reclassifiedFrom) continue;
    rows.push({
      key: line.id, name: line.name, type: line.type as SummaryAccountType, subtype: line.subtype,
      amountMinor: line.amountsMinor[0],
      link: { kind: line.reclassifiedFrom === "customer" ? "receivables" : "payables" },
    });
  }

  const layout = getChartLayout(businessId, userId);
  // All profit to date closes the balance sheet on lines of its own after the
  // equity groups, as on the report: Assets = Liabilities + Equity.
  const equity = balanceSheet.profit
    .filter((line) => line.key === "profit-this-year" || line.amountsMinor[0] !== 0)
    .reduce((section, line) => appendSummaryLine(section, {
      key: line.key, name: line.name, amountMinor: line.amountsMinor[0], link: { kind: "profit", ...line.periods[0] },
    }), buildSummarySection("equity", "Equity", "equity", rows, layout));

  const income = buildSummarySection("income", "Income", "income", rows, layout);
  const costOfSales = rows.some((row) => sectionOfAccount(row) === "cost_of_sales")
    ? buildSummarySection("cost_of_sales", "Cost of sales", "cost_of_sales", rows, layout)
    : null;
  const expenses = buildSummarySection("expenses", "Expenses", "expense", rows, layout);
  const grossProfitMinor = costOfSales ? addMinor([income.totalMinor, -costOfSales.totalMinor]) : null;

  return {
    from,
    to,
    asOf,
    assets: buildSummarySection("assets", "Assets", "asset", rows, layout),
    liabilities: buildSummarySection("liabilities", "Liabilities", "liability", rows, layout),
    equity,
    income,
    costOfSales,
    grossProfitMinor,
    expenses,
    netProfitMinor: addMinor([income.totalMinor, -(costOfSales?.totalMinor ?? 0), -expenses.totalMinor]),
  };
}

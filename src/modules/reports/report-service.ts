import { addMinor, sumMinorRatios } from "@/modules/accounting/calculations/money";
import { getPayablesAging, getReceivablesAging } from "./aging-service";
import { getBusinessDb } from "@/core/db/business";
import { SALES_ALLOCATED_BASE_EXPR, SALES_ALLOCATED_CTE } from "@/modules/shared/list-query-helpers";
import { getBusinessTodayIso } from "@/core/format";
import { validIsoDate } from "@/core/dates";
import {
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
};

export function getGeneralLedger(
  businessId: string,
  userId: string,
  filters: LedgerFilters,
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const conditions = ["je.status = 'posted'"];
  const values: string[] = [];
  const dateFrom = validIsoDate(filters.dateFrom);
  const dateTo = validIsoDate(filters.dateTo);
  if (dateFrom) {
    conditions.push("je.date >= ?");
    values.push(dateFrom);
  }
  if (dateTo) {
    conditions.push("je.date <= ?");
    values.push(dateTo);
  }
  if (filters.accountId) {
    conditions.push("a.id = ?");
    values.push(filters.accountId);
  }
  if (filters.customerId) {
    conditions.push("jl.customer_id = ?");
    values.push(filters.customerId);
  }
  const opening = new Map<string, number>();
  if (dateFrom) {
    const openingConditions = ["je.status = 'posted'", "je.date < ?"];
    const openingValues = [dateFrom];
    if (filters.accountId) {
      openingConditions.push("a.id = ?");
      openingValues.push(filters.accountId);
    }
    if (filters.customerId) {
      openingConditions.push("jl.customer_id = ?");
      openingValues.push(filters.customerId);
    }
    const openingRows = sqlite.prepare(`
      SELECT a.id AS account_id, a.type AS account_type,
        COALESCE(SUM(jl.debit_minor), 0) AS debit_minor,
        COALESCE(SUM(jl.credit_minor), 0) AS credit_minor
      FROM journal_lines jl
      INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
      INNER JOIN accounts a ON a.id = jl.account_id
      WHERE ${openingConditions.join(" AND ")}
      GROUP BY a.id
    `).all(...openingValues) as {
      account_id: string;
      account_type: "asset" | "liability" | "equity" | "income" | "expense";
      debit_minor: number;
      credit_minor: number;
    }[];
    for (const row of openingRows) {
      const naturalDebit = row.account_type === "asset" || row.account_type === "expense";
      opening.set(
        row.account_id,
        naturalDebit
          ? row.debit_minor - row.credit_minor
          : row.credit_minor - row.debit_minor,
      );
    }
  }
  const rows = sqlite
    .prepare(`
      SELECT je.id AS journal_entry_id, je.entry_number, je.date, je.source_type,
             je.source_id, jl.position, jl.description, jl.debit_minor,
             jl.credit_minor, jl.reference, a.id AS account_id, a.name AS account_name, a.type AS account_type
      FROM journal_lines jl
      INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
      INNER JOIN accounts a ON a.id = jl.account_id
      WHERE ${conditions.join(" AND ")}
      ORDER BY je.date, je.entry_number, jl.position
    `)
    .all(...values) as {
      journal_entry_id: string;
      entry_number: string;
      date: string;
      source_type: string;
      source_id: string;
      position: number;
      description: string;
      debit_minor: number;
      credit_minor: number;
      reference: string | null;
      account_id: string;

      account_name: string;
      account_type: "asset" | "liability" | "equity" | "income" | "expense";
    }[];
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

export function getTrialBalance(businessId: string, userId: string, throughDate?: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const date = validIsoDate(throughDate) ?? "9999-12-31";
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
    .filter((row) => row.document_kind === "invoice")
    .map((row) => ({ ...row, customer_id: row.party_id, customer_name: row.party_name }));
}

/**
 * Open purchase invoices, aged from `asOfDate`. Without a date every open
 * invoice is listed (aged from business today). See aging-service for the full report.
 */
export function getAccountsPayable(businessId: string, userId: string, asOfDate?: string) {
  return getPayablesAging(businessId, userId, asOfDate, { includeFutureDated: !asOfDate }).rows
    .filter((row) => row.document_kind === "invoice")
    .map((row) => ({ ...row, supplier_id: row.party_id, supplier_name: row.party_name }));
}

export function getBankBalance(businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const row = sqlite
    .prepare(`
      SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) AS balance_minor
      FROM journal_lines jl
      INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
      INNER JOIN accounts a ON a.id = jl.account_id
      WHERE a.subtype IN ('bank', 'cash')
    `)
    .get() as { balance_minor: number };
  return row.balance_minor;
}


export function getDashboardCounts(businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);

  const safeCount = (query: string) => {
    try {
      const result = sqlite.prepare(query).get() as { c: number } | undefined;
      return result?.c ?? 0;
    } catch {
      return 0;
    }
  };

  try {
    const row = sqlite
      .prepare(`
        SELECT
          (SELECT COUNT(*) FROM customers) AS customers,
          (SELECT COUNT(*) FROM sales_quotes WHERE document_status <> 'superseded') AS salesQuotes,
          (SELECT COUNT(*) FROM sales_orders WHERE document_status <> 'superseded') AS salesOrders,
          (SELECT COUNT(*) FROM sales_proformas) AS salesProformas,
          (SELECT COUNT(*) FROM sales_invoices) AS salesInvoices,
          (SELECT COUNT(*) FROM sales_credit_notes) AS salesCreditNotes,
          (SELECT COUNT(*) FROM delivery_notes) AS deliveryNotes,
          (SELECT COUNT(*) FROM suppliers) AS suppliers,
          (SELECT COUNT(*) FROM purchase_quotes WHERE document_status <> 'superseded') AS purchaseQuotes,
          (SELECT COUNT(*) FROM purchase_orders WHERE status <> 'superseded') AS purchaseOrders,
          (SELECT COUNT(*) FROM purchase_proformas) AS purchaseProformas,
          (SELECT COUNT(*) FROM purchase_invoices) AS purchaseInvoices,
          (SELECT COUNT(*) FROM supplier_payments) AS supplierPayments,
          (SELECT COUNT(*) FROM debit_notes) AS debitNotes,
          (SELECT COUNT(*) FROM goods_receipts) AS goodsReceipts,
          (SELECT COUNT(*) FROM inventory_items) AS inventoryItems,
          (SELECT COUNT(*) FROM accounts WHERE subtype IN ('bank', 'cash')) AS bankAccounts,
          (SELECT COUNT(*) FROM receipts) AS receipts,
          (SELECT COUNT(*) FROM journal_entries) AS journals,
          (SELECT COUNT(*) FROM accounts) AS chartOfAccounts,
          (SELECT COUNT(*) FROM employees WHERE is_active = 1) AS employees,
          (SELECT COUNT(*) FROM payslips) AS payslips,
          (SELECT COUNT(*) FROM payslip_items) AS payslipItems,
          (SELECT COUNT(*) FROM projects) AS projects,
          (SELECT COUNT(*) FROM vat_periods) AS vatPeriods
      `)
      .get() as {
      customers: number;
      salesQuotes: number;
      salesOrders: number;
      salesProformas: number;
      salesInvoices: number;
      salesCreditNotes: number;
      deliveryNotes: number;
      suppliers: number;
      purchaseQuotes: number;
      purchaseOrders: number;
      purchaseProformas: number;
      purchaseInvoices: number;
      supplierPayments: number;
      debitNotes: number;
      goodsReceipts: number;
      inventoryItems: number;
      bankAccounts: number;
      receipts: number;
      journals: number;
      chartOfAccounts: number;
      employees: number;
      payslips: number;
      payslipItems: number;
      projects: number;
      vatPeriods: number;
    };

    return {
      ...row,
      payments: row.supplierPayments,
    };
  } catch {
    const supplierPayments = safeCount("SELECT COUNT(*) as c FROM supplier_payments");
    return {
      customers: safeCount("SELECT COUNT(*) as c FROM customers"),
      salesQuotes: safeCount("SELECT COUNT(*) as c FROM sales_quotes WHERE document_status <> 'superseded'"),
      salesOrders: safeCount("SELECT COUNT(*) as c FROM sales_orders WHERE document_status <> 'superseded'"),
      salesProformas: safeCount("SELECT COUNT(*) as c FROM sales_proformas"),
      salesInvoices: safeCount("SELECT COUNT(*) as c FROM sales_invoices"),
      salesCreditNotes: safeCount("SELECT COUNT(*) as c FROM sales_credit_notes"),
      deliveryNotes: safeCount("SELECT COUNT(*) as c FROM delivery_notes"),
      suppliers: safeCount("SELECT COUNT(*) as c FROM suppliers"),
      purchaseQuotes: safeCount("SELECT COUNT(*) as c FROM purchase_quotes WHERE document_status <> 'superseded'"),
      purchaseOrders: safeCount("SELECT COUNT(*) as c FROM purchase_orders WHERE status <> 'superseded'"),
      purchaseProformas: safeCount("SELECT COUNT(*) as c FROM purchase_proformas"),
      purchaseInvoices: safeCount("SELECT COUNT(*) as c FROM purchase_invoices"),
      supplierPayments,
      payments: supplierPayments,
      debitNotes: safeCount("SELECT COUNT(*) as c FROM debit_notes"),
      goodsReceipts: safeCount("SELECT COUNT(*) as c FROM goods_receipts"),
      inventoryItems: safeCount("SELECT COUNT(*) as c FROM inventory_items"),
      bankAccounts: safeCount("SELECT COUNT(*) as c FROM accounts WHERE subtype IN ('bank', 'cash')"),
      receipts: safeCount("SELECT COUNT(*) as c FROM receipts"),
      journals: safeCount("SELECT COUNT(*) as c FROM journal_entries"),
      chartOfAccounts: safeCount("SELECT COUNT(*) as c FROM accounts"),
      employees: safeCount("SELECT COUNT(*) as c FROM employees WHERE is_active = 1"),
      payslips: safeCount("SELECT COUNT(*) as c FROM payslips"),
      payslipItems: safeCount("SELECT COUNT(*) as c FROM payslip_items"),
      projects: safeCount("SELECT COUNT(*) as c FROM projects"),
      vatPeriods: safeCount("SELECT COUNT(*) as c FROM vat_periods"),
    };
  }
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

  const now = new Date();
  const months: { key: string; label: string }[] = [];
  for (let i = monthsCount - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const label = d.toLocaleDateString("en-US", { month: "short", year: "numeric" });
    months.push({ key, label });
  }

  const startKey = months[0].key;
  const endKey = months[months.length - 1].key;

  const rows = sqlite
    .prepare(`
      SELECT 
        a.type,
        substr(je.date, 1, 7) AS month,
        COALESCE(SUM(CASE WHEN a.type = 'income' THEN jl.credit_minor - jl.debit_minor ELSE jl.debit_minor - jl.credit_minor END), 0) AS net_minor
      FROM accounts a
      INNER JOIN journal_lines jl ON a.id = jl.account_id
      INNER JOIN journal_entries je ON jl.journal_entry_id = je.id AND je.status = 'posted'
      WHERE a.type IN ('income', 'expense') AND substr(je.date, 1, 7) >= ? AND substr(je.date, 1, 7) <= ?
      GROUP BY a.type, substr(je.date, 1, 7)
    `)
    .all(startKey, endKey) as { type: string; month: string; net_minor: number }[];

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

export function getReceivablesAgingSummary(businessId: string, userId: string): ReceivablesAgingSummary {
  const { sqlite } = getBusinessDb(businessId, userId);
  const today = getBusinessTodayIso();

  const row = sqlite
    .prepare(`
      WITH ${SALES_ALLOCATED_CTE},
      open_receivables AS (
        SELECT
          (i.base_total_minor - (${SALES_ALLOCATED_BASE_EXPR})) AS base_balance_minor,
          COALESCE(NULLIF(i.due_date, ''), @today) AS effective_due_date,
          CAST(ROUND(julianday(@today) - julianday(COALESCE(NULLIF(i.due_date, ''), @today))) AS INTEGER) AS age_days
        FROM sales_invoices i
        LEFT JOIN receipt_alloc ra ON ra.invoice_id = i.id
        LEFT JOIN credit_alloc ca ON ca.invoice_id = i.id
        WHERE i.document_status = 'posted'
          AND (i.base_total_minor - (${SALES_ALLOCATED_BASE_EXPR})) > 0
      )
      SELECT
        COALESCE(SUM(CASE WHEN effective_due_date >= @today THEN base_balance_minor ELSE 0 END), 0) AS currentMinor,
        COALESCE(SUM(CASE WHEN effective_due_date >= @today THEN 1 ELSE 0 END), 0) AS currentCount,
        COALESCE(SUM(CASE WHEN effective_due_date < @today AND age_days <= 30 THEN base_balance_minor ELSE 0 END), 0) AS days30Minor,
        COALESCE(SUM(CASE WHEN effective_due_date < @today AND age_days <= 30 THEN 1 ELSE 0 END), 0) AS days30Count,
        COALESCE(SUM(CASE WHEN effective_due_date < @today AND age_days > 30 AND age_days <= 60 THEN base_balance_minor ELSE 0 END), 0) AS days60Minor,
        COALESCE(SUM(CASE WHEN effective_due_date < @today AND age_days > 30 AND age_days <= 60 THEN 1 ELSE 0 END), 0) AS days60Count,
        COALESCE(SUM(CASE WHEN effective_due_date < @today AND age_days > 60 THEN base_balance_minor ELSE 0 END), 0) AS days60PlusMinor,
        COALESCE(SUM(CASE WHEN effective_due_date < @today AND age_days > 60 THEN 1 ELSE 0 END), 0) AS days60PlusCount,
        COALESCE(SUM(base_balance_minor), 0) AS totalMinor,
        COUNT(*) AS totalCount
      FROM open_receivables
    `)
    .get({ today }) as {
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

  return {
    currentMinor: Number(row.currentMinor || 0),
    currentCount: Number(row.currentCount || 0),
    days30Minor: Number(row.days30Minor || 0),
    days30Count: Number(row.days30Count || 0),
    days60Minor: Number(row.days60Minor || 0),
    days60Count: Number(row.days60Count || 0),
    days60PlusMinor: Number(row.days60PlusMinor || 0),
    days60PlusCount: Number(row.days60PlusCount || 0),
    totalMinor: Number(row.totalMinor || 0),
    totalCount: Number(row.totalCount || 0),
  };
}

type CashAllocationRow = { id: string; name: string; type: string; subtype: string; amountMinor: number; allocatedMinor: number; totalMinor: number };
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
  const to = validIsoDate(toDate) ?? "9999-12-31";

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
            WHERE jl_cash.journal_entry_id = je.id AND a_cash.subtype IN ('bank', 'cash')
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

    // 2–5. Documents settled in cash in the date range, spread over their lines
    // pro rata (line amount / document total × base amount settled). Only P&L
    // accounts count: a bill line for a stock item (Inventory asset) counts as
    // that item's cost of sales when paid. Non-recoverable VAT is part of the
    // cost, as on the accrual basis. Refunds of credit / debit notes reverse
    // the income or cost they carried.
    const allocated = (sql: string) => sqlite.prepare(sql).all(from, to) as CashAllocationRow[];
    const lineAccount = (alias: string, accountColumn: string) => `CASE WHEN ${alias}.item_id IS NOT NULL AND acct_line.type NOT IN ('income', 'expense') THEN ii.cost_of_sales_account_id ELSE ${alias}.${accountColumn} END`;
    const purchaseLineAmount = (alias: string) => `${alias}.net_amount_minor + CASE WHEN COALESCE(tc.is_recoverable, 0) = 0 THEN ${alias}.tax_amount_minor ELSE 0 END`;
    const settledBase = (alias: string, docAlias: string) => `CASE WHEN ${alias}.base_carrying_amount_released > 0 THEN ${alias}.base_carrying_amount_released ELSE CAST(ROUND(${alias}.amount_minor * 1.0 * ${docAlias}.base_total_minor / ${docAlias}.total_minor) AS INTEGER) END`;

    // 2. Cash collected on sales invoices via receipts
    const invoiceReceiptRows = cashAllocationTotals(allocated(`
        SELECT a.id, a.name, a.type, a.subtype,
               sil.net_amount_minor AS amountMinor, ${settledBase("ra", "si")} AS allocatedMinor, si.total_minor AS totalMinor
        FROM receipt_allocations ra
        INNER JOIN receipts r ON r.id = ra.receipt_id
          AND r.document_status = 'posted'
          AND r.date >= ? AND r.date <= ?
        INNER JOIN sales_invoices si ON si.id = ra.sales_invoice_id
        INNER JOIN sales_invoice_lines sil ON sil.invoice_id = si.id
        INNER JOIN accounts a ON a.id = sil.sales_account_id
        WHERE si.total_minor > 0 AND a.type IN ('income', 'expense')
      `), "credit_total");

    // 3. Cash refunded to customers on credit notes (reduces the income)
    const customerRefundRows = cashAllocationTotals(allocated(`
        SELECT a.id, a.name, a.type, a.subtype,
               cnl.net_amount_minor AS amountMinor, cr.released_carrying_amount_minor AS allocatedMinor, cn.total_minor AS totalMinor
        FROM customer_refunds cr
        INNER JOIN sales_credit_notes cn ON cn.id = cr.credit_note_id
        INNER JOIN sales_credit_note_lines cnl ON cnl.credit_note_id = cn.id
        INNER JOIN accounts a ON a.id = cnl.sales_account_id
        WHERE cr.document_status = 'posted' AND cr.date >= ? AND cr.date <= ?
          AND cn.total_minor > 0 AND a.type IN ('income', 'expense')
      `), "debit_total");

    // 4. Cash paid on purchase invoices via supplier payments
    const billPaymentRows = cashAllocationTotals(allocated(`
        SELECT a.id, a.name, a.type, a.subtype,
               ${purchaseLineAmount("pil")} AS amountMinor, ${settledBase("spa", "pi")} AS allocatedMinor, pi.total_minor AS totalMinor
        FROM supplier_payment_allocations spa
        INNER JOIN supplier_payments sp ON sp.id = spa.payment_id
          AND sp.document_status = 'posted'
          AND sp.date >= ? AND sp.date <= ?
        INNER JOIN purchase_invoices pi ON pi.id = spa.purchase_invoice_id
        INNER JOIN purchase_invoice_lines pil ON pil.purchase_invoice_id = pi.id
        INNER JOIN accounts acct_line ON acct_line.id = pil.expense_account_id
        LEFT JOIN inventory_items ii ON ii.id = pil.item_id
        LEFT JOIN tax_codes tc ON tc.id = pil.tax_code_id
        INNER JOIN accounts a ON a.id = ${lineAccount("pil", "expense_account_id")}
        WHERE pi.total_minor > 0 AND a.type IN ('income', 'expense')
      `), "debit_total");

    // 5. Cash refunded by suppliers on debit notes (reduces the cost)
    const supplierRefundRows = cashAllocationTotals(allocated(`
        SELECT a.id, a.name, a.type, a.subtype,
               ${purchaseLineAmount("dnl")} AS amountMinor, sr.released_carrying_amount_minor AS allocatedMinor, dn.total_minor AS totalMinor
        FROM supplier_refunds sr
        INNER JOIN debit_notes dn ON dn.id = sr.debit_note_id
        INNER JOIN debit_note_lines dnl ON dnl.debit_note_id = dn.id
        INNER JOIN accounts acct_line ON acct_line.id = dnl.expense_account_id
        LEFT JOIN inventory_items ii ON ii.id = dnl.item_id
        LEFT JOIN tax_codes tc ON tc.id = dnl.tax_code_id
        INNER JOIN accounts a ON a.id = ${lineAccount("dnl", "expense_account_id")}
        WHERE sr.document_status = 'posted' AND sr.date >= ? AND sr.date <= ?
          AND dn.total_minor > 0 AND a.type IN ('income', 'expense')
      `), "credit_total");

    const map = new Map<string, { id: string; name: string; type: string; subtype: string; debit_total: number; credit_total: number }>();
    for (const r of [...directRows, ...invoiceReceiptRows, ...customerRefundRows, ...billPaymentRows, ...supplierRefundRows]) {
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

export type ComparativePeriodSpec = {
  label: string;
  dateFrom?: string;
  dateTo?: string;
};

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
};

function shiftIsoDate(dateStr: string, deltaDays: number, deltaYears = 0, deltaMonths = 0): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y + deltaYears, (m - 1) + deltaMonths, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

export function resolveComparativePnlPeriods(params: {
  dateFrom?: string;
  dateTo?: string;
  compareMode?: string;
  compareDateFrom?: string;
  compareDateTo?: string;
}): ComparativePeriodSpec[] {
  const today = getBusinessTodayIso();
  const currentFrom = validIsoDate(params.dateFrom);
  const currentTo = validIsoDate(params.dateTo);
  const currentLabel =
    currentFrom || currentTo ? `${currentFrom ?? "Start"} – ${currentTo ?? "Today"}` : "Current Period";
  const periods: ComparativePeriodSpec[] = [
    { label: currentLabel, dateFrom: currentFrom, dateTo: currentTo },
  ];

  const mode = params.compareMode;
  if (!mode || mode === "none") return periods;

  if (mode === "custom") {
    const cmpFrom = validIsoDate(params.compareDateFrom);
    const cmpTo = validIsoDate(params.compareDateTo);
    if (cmpFrom || cmpTo) {
      periods.push({
        label: `${cmpFrom ?? "Start"} – ${cmpTo ?? "Today"}`,
        dateFrom: cmpFrom,
        dateTo: cmpTo,
      });
    }
    return periods;
  }

  if (mode === "prior_year") {
    const end = currentTo ?? today;
    const start = currentFrom ?? `${end.slice(0, 4)}-01-01`;
    const cmpFrom = shiftIsoDate(start, 0, -1, 0);
    const cmpTo = shiftIsoDate(end, 0, -1, 0);
    periods[0] = { label: `${start} – ${end}`, dateFrom: start, dateTo: end };
    periods.push({ label: `${cmpFrom} – ${cmpTo}`, dateFrom: cmpFrom, dateTo: cmpTo });
    return periods;
  }

  if (mode === "prior_period") {
    const end = currentTo ?? today;
    const start = currentFrom ?? `${end.slice(0, 7)}-01`;
    const spanDays = Math.max(
      1,
      Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1,
    );
    const cmpTo = shiftIsoDate(start, -1);
    const cmpFrom = shiftIsoDate(cmpTo, -(spanDays - 1));
    periods[0] = { label: `${start} – ${end}`, dateFrom: start, dateTo: end };
    periods.push({ label: `${cmpFrom} – ${cmpTo}`, dateFrom: cmpFrom, dateTo: cmpTo });
    return periods;
  }

  if (mode === "last_3_months" || mode === "last_4_quarters") {
    const anchor = currentTo ?? today;
    const [ay, am] = anchor.split("-").map(Number);
    const count = mode === "last_4_quarters" ? 4 : 3;
    const multi: ComparativePeriodSpec[] = [];
    for (let i = count - 1; i >= 0; i--) {
      if (mode === "last_3_months") {
        const startDt = new Date(Date.UTC(ay, am - 1 - i, 1));
        const endDt = new Date(Date.UTC(ay, am - i, 0));
        multi.push({
          label: startDt.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }),
          dateFrom: startDt.toISOString().slice(0, 10),
          dateTo: endDt.toISOString().slice(0, 10),
        });
      } else {
        const qEnd = new Date(Date.UTC(ay, am - i * 3, 0));
        const qStart = new Date(Date.UTC(qEnd.getUTCFullYear(), qEnd.getUTCMonth() - 2, 1));
        multi.push({
          label: `${qStart.toISOString().slice(0, 7)}..${qEnd.toISOString().slice(0, 7)}`,
          dateFrom: qStart.toISOString().slice(0, 10),
          dateTo: qEnd.toISOString().slice(0, 10),
        });
      }
    }
    return multi;
  }

  return periods;
}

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

export function resolveComparativeBalanceDates(params: {
  throughDate?: string;
  compareMode?: string;
  compareThroughDate?: string;
}): Array<{ label: string; throughDate?: string }> {
  const today = getBusinessTodayIso();
  const baseDate = validIsoDate(params.throughDate) ?? today;
  const dates: Array<{ label: string; throughDate?: string }> = [
    { label: `As of ${baseDate}`, throughDate: baseDate },
  ];
  const mode = params.compareMode;
  if (!mode || mode === "none") return dates;

  if (mode === "custom") {
    const cmp = validIsoDate(params.compareThroughDate);
    if (cmp) dates.push({ label: `As of ${cmp}`, throughDate: cmp });
    return dates;
  }
  if (mode === "prior_month") {
    const cmp = shiftIsoDate(baseDate, 0, 0, -1);
    dates.push({ label: `As of ${cmp}`, throughDate: cmp });
    return dates;
  }
  if (mode === "prior_quarter") {
    const cmp = shiftIsoDate(baseDate, 0, 0, -3);
    dates.push({ label: `As of ${cmp}`, throughDate: cmp });
    return dates;
  }
  if (mode === "prior_year") {
    const cmp = shiftIsoDate(baseDate, 0, -1, 0);
    dates.push({ label: `As of ${cmp}`, throughDate: cmp });
    return dates;
  }
  return dates;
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
  `).get(validIsoDate(throughDate) ?? "9999-12-31", controlAccountId) as { total: number };
  return row.total;
}

export function getComparativeBalanceSheet(
  businessId: string,
  userId: string,
  dates: Array<{ label: string; throughDate?: string }>,
): {
  accounts: ComparativeBalanceSheetRow[];
  retainedEarningsMinor: number[];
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
  const { sqlite } = getBusinessDb(businessId, userId);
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
      return { ...entry, varianceMinor, variancePercent };
    });

  return { accounts, retainedEarningsMinor };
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
  tie(ids(settings.fx_gain, settings.fx_loss, settings.fx_unrealized), exists(`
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
      hasActivity: withActivity.has(account.id),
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

  const equity = buildSummarySection("equity", "Equity", "equity", rows);
  // Retained earnings (all profit to date, this period's included) closes the
  // balance sheet: Assets = Liabilities + Equity.
  const retainedEarningsMinor = balanceSheet.retainedEarningsMinor[0];
  const retained = { key: "retained-earnings", name: "Retained earnings", amountMinor: retainedEarningsMinor, link: { kind: "retained_earnings" } as const };
  const equityGroup = equity.groups.find((group) => group.key === "equity");
  if (equityGroup) {
    equityGroup.lines.push(retained);
    equityGroup.totalMinor = addMinor([equityGroup.totalMinor, retainedEarningsMinor]);
  } else {
    equity.groups.unshift({ key: "equity", label: "Equity", totalMinor: retainedEarningsMinor, lines: [retained] });
  }
  equity.totalMinor = addMinor([equity.totalMinor, retainedEarningsMinor]);

  const income = buildSummarySection("income", "Income", "income", rows);
  const costRows = rows.filter((row) => row.type === "expense" && row.subtype === "cost_of_sales");
  const costOfSales = costRows.length ? buildSummarySection("cost_of_sales", "Cost of sales", "expense", costRows) : null;
  const expenses = buildSummarySection("expenses", "Expenses", "expense",
    rows.filter((row) => !(row.type === "expense" && row.subtype === "cost_of_sales")));
  const grossProfitMinor = costOfSales ? addMinor([income.totalMinor, -costOfSales.totalMinor]) : null;

  return {
    from,
    to,
    asOf,
    assets: buildSummarySection("assets", "Assets", "asset", rows),
    liabilities: buildSummarySection("liabilities", "Liabilities", "liability", rows),
    equity,
    income,
    costOfSales,
    grossProfitMinor,
    expenses,
    netProfitMinor: addMinor([income.totalMinor, -(costOfSales?.totalMinor ?? 0), -expenses.totalMinor]),
  };
}

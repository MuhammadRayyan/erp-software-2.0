import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { liveAtSql } from "./aging-service";
import { partyStartCurrency } from "@/modules/currency/currency";
import { getBusinessTodayIso } from "@/core/format";
import { partyBalancesSql } from "@/modules/shared/party-balances";
import { BROUGHT_FORWARD } from "./report-periods";

/**
 * Statement, aging and totals of one customer or supplier, shared by
 * `customer-statement-service.ts` and `supplier-statement-service.ts`.
 *
 * The two sides differ in tables and in which way the balance runs: a
 * customer's balance is what they owe (debit − credit), a supplier's what is
 * owed to them (credit − debit). Each service keeps its own statement query
 * (which documents are debits or credits, the supplier's own invoice number
 * as reference) and passes it in a {@link PartyStatementConfig}.
 */

export type StatementOptions = {
  fromDate?: string | null;
  toDate?: string | null;
  currencyCode?: string | null;
};

export type AgingBuckets = {
  asOfDate: string;
  currencyCode: string;
  currentMinor: number;
  days30Minor: number;
  days60Minor: number;
  days90Minor: number;
  days90PlusMinor: number;
  totalMinor: number;
};

type PartyStatementRow = {
  date: string;
  entry_number: string;
  source_type: string;
  source_id: string;
  description: string;
  reference: string | null;
  currency_code: string;
  debit_minor: number;
  credit_minor: number;
  base_debit_minor: number;
  base_credit_minor: number;
  balanceMinor: number;
};

export type PartyStatementConfig = {
  /** `customers` or `suppliers`: the default currency when nothing is posted yet. */
  partyTable: string;
  /** Party id column on every document table, e.g. `customer_id`. */
  partyColumn: string;
  /**
   * The party's posted documents as statement rows (`date, entry_number,
   * source_type, source_id, description, reference, currency_code,
   * debit_minor, credit_minor, base_debit_minor, base_credit_minor`), in
   * statement order; the party id is the named parameter `@partyId`.
   */
  statementSql: string;
  /** "debit": balance = debit − credit (customers); "credit": credit − debit (suppliers). */
  balance: "debit" | "credit";
  /** Invoices or bills. */
  documents: { table: string };
  /** Receipts or supplier payments, and their allocations to documents. */
  payments: { table: string; allocationTable: string; allocationPaymentColumn: string; allocationDocumentColumn: string };
  /** Credit notes or debit notes, and their allocations to documents. */
  notes: { table: string; dateColumn: string; allocationTable: string; allocationNoteColumn: string; allocationDocumentColumn: string };
  /** Customer or supplier refunds. */
  refunds: { table: string };
};

function parseDateUtc(dateStr: string): number {
  const parts = dateStr.slice(0, 10).split("-");
  const y = parseInt(parts[0], 10) || 1970;
  const m = parseInt(parts[1], 10) || 1;
  const d = parseInt(parts[2], 10) || 1;
  return Date.UTC(y, m - 1, d);
}

function getDaysDifference(asOfDateStr: string, dueDateStr: string): number {
  const asOf = parseDateUtc(asOfDateStr);
  const due = parseDateUtc(dueDateStr);
  return Math.floor((asOf - due) / (1000 * 60 * 60 * 24));
}

/** The currencies the invoices and payments of a customer or supplier are in. */
export function statementCurrencies(businessId: string, userId: string, side: "customer" | "supplier", partyId: string) {
  const [party, ...tables] = side === "customer" ? ["customer_id", "sales_invoices", "receipts"] : ["supplier_id", "purchase_invoices", "supplier_payments"];
  return getBusinessDb(businessId, userId).sqlite.prepare(tables.map((table) => `SELECT currency_code FROM ${table} WHERE ${party} = @partyId`).join(" UNION ")).pluck().all({ partyId }) as string[];
}

function openingRow(date: string, currencyCode: string, balanceMinor: number): PartyStatementRow {
  return {
    date,
    entry_number: "OPENING",
    source_type: "opening_balance",
    source_id: "opening",
    description: BROUGHT_FORWARD,
    reference: null,
    currency_code: currencyCode,
    debit_minor: 0,
    credit_minor: 0,
    base_debit_minor: 0,
    base_credit_minor: 0,
    balanceMinor,
  };
}

type StatementRow = Omit<PartyStatementRow, "balanceMinor"> & { sort_rank: number; sort_at: string };
/** Same-day entries: documents first, then what settles them, refunds, and what was taken back last. */
const byDay = (a: StatementRow, b: StatementRow) =>
  order(a.date, b.date) || a.sort_rank - b.sort_rank || order(a.sort_at, b.sort_at) || order(a.entry_number, b.entry_number);
const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** What was taken out of the books on a later day than its own (void-day-service.ts), like a receipt that came back from the bank: it stands on both days. */
function takenOutLater(sqlite: Database.Database, config: PartyStatementConfig, partyId: string): StatementRow[] {
  const { documents, payments, notes, refunds, partyColumn } = config;
  const days = new Map((sqlite.prepare(`
    SELECT je.source_type AS type, je.source_id AS id, je.date FROM journal_entries je
    WHERE je.source_id IN (${[documents, payments, notes, refunds].map(({ table }) => `SELECT id FROM ${table} WHERE ${partyColumn} = @partyId AND document_status = 'void'`).join(" UNION ALL ")})
      AND je.source_type GLOB '*_void'
  `).all({ partyId }) as { type: string; id: string; date: string }[]).map((row) => [`${row.type} ${row.id}`, row.date]));
  if (!days.size) return [];
  const voided = sqlite.prepare(config.statementSql.replaceAll("document_status = 'posted'", "document_status = 'void'")).all({ partyId }) as StatementRow[];
  return voided.flatMap((row) => {
    const date = days.get(`${row.source_type}_void ${row.source_id}`);
    return date && date > row.date ? [row, {
      ...row, date, sort_rank: 9, description: `${row.description} ${row.source_type === "receipt" || row.source_type === "supplier_payment" ? "taken back" : "cancelled"}`,
      debit_minor: row.credit_minor, credit_minor: row.debit_minor, base_debit_minor: row.base_credit_minor, base_credit_minor: row.base_debit_minor,
    }] : [];
  });
}

/**
 * The party's statement rows with a running balance per currency. With a
 * `fromDate`, earlier rows collapse into a "Balance Brought Forward" row per
 * currency (or the chosen currency; the party's default currency when it has
 * no documents at all).
 */
export function getPartyStatement(
  businessId: string,
  userId: string,
  config: PartyStatementConfig,
  partyId: string,
  optionsOrCurrency?: string | StatementOptions,
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const options: StatementOptions =
    typeof optionsOrCurrency === "string"
      ? { currencyCode: optionsOrCurrency }
      : optionsOrCurrency ?? {};
  const movement = config.balance === "debit"
    ? (row: { debit_minor: number; credit_minor: number }) => row.debit_minor - row.credit_minor
    : (row: { debit_minor: number; credit_minor: number }) => row.credit_minor - row.debit_minor;

  const rows = [...sqlite.prepare(config.statementSql).all({ partyId }) as StatementRow[], ...takenOutLater(sqlite, config, partyId)].sort(byDay);

  const filtered = options.currencyCode
    ? rows.filter((row) => row.currency_code === options.currencyCode!.toUpperCase())
    : rows;

  const { fromDate, toDate } = options;

  // Case 1: Date range with starting fromDate -> compute Balance Brought Forward
  if (fromDate) {
    const openingBalances = new Map<string, number>();
    for (const row of filtered) {
      if (row.date < fromDate) {
        openingBalances.set(row.currency_code, (openingBalances.get(row.currency_code) ?? 0) + movement(row));
      }
    }

    const openingRows: PartyStatementRow[] = [];
    if (options.currencyCode) {
      const cur = options.currencyCode.toUpperCase();
      openingRows.push(openingRow(fromDate, cur, openingBalances.get(cur) ?? 0));
    } else {
      const presentCurrencies = Array.from(new Set(filtered.map((r) => r.currency_code)));
      if (presentCurrencies.length === 0) {
        const party = sqlite.prepare(`SELECT default_currency_code FROM ${config.partyTable} WHERE id = ?`).get(partyId) as { default_currency_code?: string } | undefined;
        openingRows.push(openingRow(fromDate, partyStartCurrency(sqlite, party?.default_currency_code), 0));
      } else {
        for (const cur of presentCurrencies) {
          openingRows.push(openingRow(fromDate, cur, openingBalances.get(cur) ?? 0));
        }
      }
    }

    const runningBalances = new Map(openingBalances);
    const periodRows = filtered
      .filter((row) => row.date >= fromDate && (!toDate || row.date <= toDate))
      .map((row) => {
        const balanceMinor = (runningBalances.get(row.currency_code) ?? 0) + movement(row);
        runningBalances.set(row.currency_code, balanceMinor);
        return { ...row, balanceMinor };
      });

    return [...openingRows, ...periodRows];
  }

  // Case 2: Only toDate or unbounded
  const periodRows = toDate ? filtered.filter((row) => row.date <= toDate) : filtered;
  const balances = new Map<string, number>();
  return periodRows.map((row) => {
    const balanceMinor = (balances.get(row.currency_code) ?? 0) + movement(row);
    balances.set(row.currency_code, balanceMinor);
    return { ...row, balanceMinor };
  });
}

/** The counter-entry of a document that left the books on a later day. */
const VOID_TYPES: Record<string, string> = {
  sales_invoices: "sales_invoice_void", receipts: "receipt_void", sales_credit_notes: "sales_credit_note_void", customer_refunds: "customer_refund_void",
  purchase_invoices: "purchase_invoice_void", supplier_payments: "supplier_payment_void", debit_notes: "debit_note_void", supplier_refunds: "supplier_refund_void",
};

/**
 * Open documents of one currency in due-date buckets as of a date. The
 * buckets add up to the party's net balance: credit not allocated to a
 * document (advances, unapplied notes) is taken off the newest buckets first.
 */
export function getPartyAging(
  businessId: string,
  userId: string,
  config: PartyStatementConfig,
  partyId: string,
  asOfDate?: string,
  currencyCode?: string,
): AgingBuckets {
  const { sqlite } = getBusinessDb(businessId, userId);
  const targetAsOf = asOfDate || getBusinessTodayIso();
  const { partyColumn: party, documents, payments, notes, refunds } = config;

  let targetCurrency = currencyCode?.toUpperCase();
  if (!targetCurrency) {
    const recentDocument = sqlite.prepare(`
      SELECT currency_code FROM ${documents.table}
      WHERE ${party} = ? AND document_status = 'posted'
      ORDER BY invoice_date DESC LIMIT 1
    `).get(partyId) as { currency_code?: string } | undefined;

    targetCurrency = recentDocument?.currency_code;
    if (!targetCurrency) {
      const partyRow = sqlite.prepare(`SELECT default_currency_code FROM ${config.partyTable} WHERE id = ?`).get(partyId) as { default_currency_code?: string } | undefined;
      targetCurrency = partyStartCurrency(sqlite, partyRow?.default_currency_code);
    }
  }

  const at = { partyId, asOf: targetAsOf, currency: targetCurrency };
  const live = (alias: string, table: string) => liveAtSql(alias, VOID_TYPES[table]);
  // 1. Posted documents on or before targetAsOf
  const openDocuments = sqlite.prepare(`
    SELECT id, invoice_date, due_date, total_minor
    FROM ${documents.table} d
    WHERE ${party} = @partyId AND ${live("d", documents.table)} AND invoice_date <= @asOf AND currency_code = @currency
    ORDER BY due_date ASC, invoice_date ASC
  `).all(at) as Array<{
    id: string;
    invoice_date: string;
    due_date: string;
    total_minor: number;
  }>;

  // 2. Payment allocations on or before targetAsOf
  const paymentAllocs = sqlite.prepare(`
    SELECT a.${payments.allocationDocumentColumn} AS document_id, COALESCE(SUM(a.amount_minor), 0) AS allocated_minor
    FROM ${payments.allocationTable} a
    JOIN ${payments.table} p ON p.id = a.${payments.allocationPaymentColumn}
    WHERE p.${party} = @partyId AND ${live("p", payments.table)} AND p.date <= @asOf
    GROUP BY a.${payments.allocationDocumentColumn}
  `).all({ partyId, asOf: targetAsOf }) as Array<{ document_id: string; allocated_minor: number }>;
  const paymentAllocMap = new Map(paymentAllocs.map((a) => [a.document_id, a.allocated_minor]));

  // 3. Credit / debit note allocations on or before targetAsOf
  const noteAllocs = sqlite.prepare(`
    SELECT a.${notes.allocationDocumentColumn} AS document_id, COALESCE(SUM(a.amount_minor), 0) AS allocated_minor
    FROM ${notes.allocationTable} a
    JOIN ${notes.table} n ON n.id = a.${notes.allocationNoteColumn}
    WHERE n.${party} = @partyId AND ${live("n", notes.table)} AND n.${notes.dateColumn} <= @asOf
    GROUP BY a.${notes.allocationDocumentColumn}
  `).all({ partyId, asOf: targetAsOf }) as Array<{ document_id: string; allocated_minor: number }>;
  const noteAllocMap = new Map(noteAllocs.map((a) => [a.document_id, a.allocated_minor]));

  let currentMinor = 0;
  let days30Minor = 0;
  let days60Minor = 0;
  let days90Minor = 0;
  let days90PlusMinor = 0;
  let sumDocumentRemaining = 0;

  for (const document of openDocuments) {
    const paidMinor = paymentAllocMap.get(document.id) ?? 0;
    const notedMinor = noteAllocMap.get(document.id) ?? 0;
    const remaining = Math.max(0, document.total_minor - paidMinor - notedMinor);
    if (remaining <= 0) continue;

    sumDocumentRemaining += remaining;
    const effectiveDueDate = document.due_date || document.invoice_date;
    const daysOverdue = getDaysDifference(targetAsOf, effectiveDueDate);

    if (daysOverdue <= 0) {
      currentMinor += remaining;
    } else if (daysOverdue <= 30) {
      days30Minor += remaining;
    } else if (daysOverdue <= 60) {
      days60Minor += remaining;
    } else if (daysOverdue <= 90) {
      days90Minor += remaining;
    } else {
      days90PlusMinor += remaining;
    }
  }

  // 4. Net party balance as of targetAsOf
  const total = (table: string, column: string, dateColumn: string) =>
    (sqlite.prepare(`
      SELECT COALESCE(SUM(${column}), 0) AS total
      FROM ${table} d
      WHERE ${party} = @partyId AND ${live("d", table)} AND ${dateColumn} <= @asOf AND currency_code = @currency
    `).get(at) as { total: number }).total;

  const totalBalance = total(documents.table, "total_minor", "invoice_date")
    - total(payments.table, "amount_minor + closed_minor", "date")
    - total(notes.table, "total_minor", notes.dateColumn)
    + total(refunds.table, "amount_minor", "date");

  if (totalBalance < sumDocumentRemaining) {
    let unallocated = sumDocumentRemaining - totalBalance;
    const dedCurrent = Math.min(currentMinor, unallocated);
    currentMinor -= dedCurrent;
    unallocated -= dedCurrent;

    if (unallocated > 0) {
      const ded30 = Math.min(days30Minor, unallocated);
      days30Minor -= ded30;
      unallocated -= ded30;
    }
    if (unallocated > 0) {
      const ded60 = Math.min(days60Minor, unallocated);
      days60Minor -= ded60;
      unallocated -= ded60;
    }
    if (unallocated > 0) {
      const ded90 = Math.min(days90Minor, unallocated);
      days90Minor -= ded90;
      unallocated -= ded90;
    }
    if (unallocated > 0) {
      const ded90p = Math.min(days90PlusMinor, unallocated);
      days90PlusMinor -= ded90p;
      unallocated -= ded90p;
    }
    if (unallocated > 0) {
      currentMinor -= unallocated;
    }
  } else if (totalBalance > sumDocumentRemaining) {
    const diff = totalBalance - sumDocumentRemaining;
    currentMinor += diff;
  }

  return {
    asOfDate: targetAsOf,
    currencyCode: targetCurrency,
    currentMinor,
    days30Minor,
    days60Minor,
    days90Minor,
    days90PlusMinor,
    totalMinor: totalBalance,
  };
}

/** All-time base-currency totals of the party's posted documents, payments, notes and refunds, and what is owed now as the ledger has it: payments come in at the bank's rate, so the totals alone would miss exchange gains and losses. */
export function getPartyBaseTotals(businessId: string, userId: string, config: PartyStatementConfig, partyId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const total = (table: string, column: string) =>
    (sqlite.prepare(`
      SELECT COALESCE(SUM(${column}), 0) AS total FROM ${table}
      WHERE ${config.partyColumn} = ? AND document_status = 'posted'
    `).get(partyId) as { total: number }).total;
  const documents = total(config.documents.table, "base_total_minor");
  const payments = total(config.payments.table, "base_amount_minor");
  const notes = total(config.notes.table, "base_total_minor");
  const refunds = total(config.refunds.table, "released_carrying_amount_minor");
  const balance = sqlite.prepare(partyBalancesSql(config.partyColumn === "customer_id" ? "customer" : "supplier", true)).get(partyId) as { balance_minor: number } | undefined;
  return { documents, payments, notes, refunds, outstanding: balance?.balance_minor ?? 0 };
}

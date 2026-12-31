import type Database from "better-sqlite3";
import { REFUND_LINES } from "@/modules/settlement/refund-sql";
import { validIsoDate } from "@/core/dates";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { compareNames } from "@/lib/compare-text";
import { addMinor } from "@/modules/accounting/calculations/money";

/**
 * AR / AP aging as of a date, with a tie-out to the GL control account.
 *
 * A document counts at the as-of date when it is dated on/before it and was
 * live then: still posted, or voided by a reversal dated after the as-of date
 * (voids post their reversal on the void date, so the GL still carries the
 * document before that). An allocation reduces a document once both sides
 * exist, i.e. on the later of the two document dates — the same date
 * settlement uses for any realized FX it books on a later credit application.
 * Unapplied receipts / payments / credit and debit notes (less what was
 * refunded from them) are listed as credit rows so the
 * report total is the subledger balance that should equal the control account.
 *
 * An invoice can be settled more than once at a past date: its receipt was voided
 * later, and another one was entered with an earlier date. The ledger carries both
 * until the void date, so the invoice is listed with a negative amount, as a credit.
 */

export type AgingBucket = "Current" | "1–30" | "31–60" | "61–90" | "90+" | "Credit";
export const agingBucketOrder: AgingBucket[] = ["Current", "1–30", "31–60", "61–90", "90+", "Credit"];

export type AgingRow = {
  /** "invoice" for open documents (in the Credit bucket: overpaid at that date); the other kinds are unapplied credits. */
  document_kind: "invoice" | "receipt" | "credit_note" | "payment" | "debit_note";
  party_id: string;
  party_name: string;
  document_id: string;
  document_number: string;
  /** What the supplier calls his invoice; only on purchase invoices. */
  supplier_number?: string | null;
  document_date: string;
  due_date: string;
  currency_code: string;
  /** Open amount in document currency (negative for credits). */
  foreign_open_minor: number;
  /** Open carrying amount in base currency (negative for credits). */
  base_carrying_minor: number;
  age_days: number;
  age_bucket: AgingBucket;
  unpaid_minor: number;
  overdue_minor: number;
  total_minor: number;
};

type AgingTieOut = {
  controlAccountId: string | null;
  controlAccountName: string | null;
  subledgerMinor: number;
  /** Posted revaluations of foreign money that stand on that day: in the ledger, not in the documents. */
  revaluations: { id: string; number: string; amountMinor: number }[];
  glMinor: number;
  differenceMinor: number;
};

/** What a credit is called, on the page and in print; an invoice settled twice is one too. */
export const CREDIT_LABELS: Record<AgingRow["document_kind"], string> = {
  invoice: "Overpaid", receipt: "Unused receipt", credit_note: "Unused credit note", payment: "Unused payment", debit_note: "Unused debit note",
};
export const agingBucketLabel = (bucket: AgingBucket) => (bucket === "Credit" ? "Unused credits" : bucket === "Current" ? "Not due" : `${bucket} days`);
/** The two sides of the total, in the words of the balance sheet, which shows them apart. */
export const AGING_SIDES = {
  receivable: { party: "Customer", owed: "Customers who owe you", credits: "Customer credits" },
  payable: { party: "Supplier", owed: "Suppliers to pay", credits: "Supplier advances" },
} as const;

export type AgingReport = {
  asOfDate: string;
  rows: AgingRow[];
  bucketTotals: Record<AgingBucket, number>;
  tieOut: AgingTieOut;
};

export type AgingOptions = {
  /**
   * Keep documents dated after the as-of date (legacy "everything open" view);
   * ages are still measured from the as-of date. The tie-out is then not
   * meaningful and should not be shown.
   */
  includeFutureDated?: boolean;
  /** Only documents in another currency than the base one, for the FX revaluation; no tie-out either. */
  foreignOnly?: boolean;
};

function resolveAsOfDate(value?: string | null) {
  return validIsoDate(value) ?? getBusinessTodayIso();
}

/** SQL predicate: `alias` was live (posted, or not yet voided) at @asOf. Constant inputs only. */
export function liveAtSql(alias: string, voidSourceType: string) {
  return `(${alias}.document_status = 'posted' OR (${alias}.document_status = 'void' AND COALESCE(
    (SELECT MIN(vje.date) FROM journal_entries vje WHERE vje.source_type = '${voidSourceType}' AND vje.source_id = ${alias}.id),
    '0000-00-00') > @asOf))`;
}

const currencySql = (alias: string, options: AgingOptions) => (options.foreignOnly ? `AND ${alias}.currency_code <> (SELECT code FROM currencies WHERE is_base = 1)` : "");

function laterDateSql(a: string, b: string) {
  return `CASE WHEN ${a} > ${b} THEN ${a} ELSE ${b} END`;
}

/**
 * SQL amount: what an allocation of a foreign note used of its credit, as the
 * ledger had it at @asOf. The exchange difference of a note that stepped in for
 * a payment is booked later than the allocation counts when that date was in a
 * closed period (note-credit.ts), so what was booked after @asOf is left out.
 */
function noteSettledAtSql(note: string, allocation: string, settled: string, fxType: "sales_credit_note_allocation" | "debit_note_allocation") {
  const [amount, party] = fxType === "debit_note_allocation" ? ["fl.credit_minor - fl.debit_minor", "supplier_id"] : ["fl.debit_minor - fl.credit_minor", "customer_id"];
  return `${settled} - CASE WHEN ${note}.exchange_rate_source = 'Base' THEN 0 ELSE COALESCE((
    SELECT SUM(${amount}) FROM journal_entries fe INNER JOIN journal_lines fl ON fl.journal_entry_id = fe.id AND fl.${party} IS NOT NULL
    WHERE fe.date > @asOf AND ((fe.source_type = '${fxType}' AND fe.source_id = ${allocation}.id)
      OR (fe.source_type IN ('${fxType}_superseded', '${fxType}_amendment') AND fe.source_id > ${allocation}.id || ':' AND fe.source_id < ${allocation}.id || ';'))
  ), 0) END`;
}

/**
 * SQL amount: what a share of a payment used of its value. An invoice can go
 * to somebody else after a payment or note on it was taken back: on the days
 * before, that is its own party's credit, at the value the ledger took off for it.
 */
const heldByParty = "CASE WHEN same_party THEN settlement_minor ELSE settlement_minor - released_minor END";

function ageOf(asOf: string, dueDate: string) {
  return Math.max(0, Math.floor((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`)) / 86_400_000));
}

function bucketFor(asOf: string, dueDate: string): AgingBucket {
  if (!dueDate || dueDate >= asOf) return "Current";
  const days = ageOf(asOf, dueDate);
  return days <= 30 ? "1–30" : days <= 60 ? "31–60" : days <= 90 ? "61–90" : "90+";
}

type RawRow = Omit<AgingRow, "age_days" | "age_bucket" | "unpaid_minor" | "overdue_minor" | "total_minor">;

/** Every document with a balance either way: leaving one out breaks the tie-out. */
function hasBalance(row: RawRow) {
  return row.foreign_open_minor !== 0 || row.base_carrying_minor !== 0;
}

/** One block per customer or supplier (by name), oldest due first within it. */
function byPartyThenDue(a: RawRow, b: RawRow): number {
  return compareNames(a.party_name, b.party_name)
    || a.party_id.localeCompare(b.party_id)
    || a.due_date.localeCompare(b.due_date)
    || a.document_number.localeCompare(b.document_number);
}

function finish(asOf: string, rows: RawRow[]): Pick<AgingReport, "rows" | "bucketTotals"> {
  const bucketTotals = Object.fromEntries(agingBucketOrder.map((bucket) => [bucket, 0])) as Record<AgingBucket, number>;
  const result = rows.map((row): AgingRow => {
    const isCredit = row.document_kind !== "invoice" || row.foreign_open_minor < 0;
    const dueDate = row.due_date || row.document_date;
    const age_bucket: AgingBucket = isCredit ? "Credit" : bucketFor(asOf, dueDate);
    bucketTotals[age_bucket] += row.base_carrying_minor;
    const overdue = !isCredit && dueDate < asOf;
    return {
      ...row,
      age_days: isCredit ? 0 : dueDate < asOf ? ageOf(asOf, dueDate) : 0,
      age_bucket,
      unpaid_minor: overdue ? 0 : row.base_carrying_minor,
      overdue_minor: overdue ? row.base_carrying_minor : 0,
      total_minor: row.base_carrying_minor,
    };
  });
  return { rows: result, bucketTotals };
}

function controlBalance(
  sqlite: Database.Database,
  accountColumn: "accounts_receivable_account_id" | "accounts_payable_account_id",
  asOf: string,
  normal: "debit" | "credit",
) {
  const account = sqlite.prepare(`
    SELECT a.id, a.name FROM business_accounting_settings s
    INNER JOIN accounts a ON a.id = s.${accountColumn}
    WHERE s.id = 'default'
  `).get() as { id: string; name: string } | undefined;
  if (!account) return { id: null, name: null, balance: 0, revaluations: [] };
  const row = sqlite.prepare(`
    SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) AS balance
    FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
    WHERE jl.account_id = ? AND je.status = 'posted' AND je.date <= ?
  `).get(account.id, asOf) as { balance: number };
  const sign = normal === "debit" ? 1 : -1;
  // A revaluation is taken back the next day, so usually only one of that very day is left.
  const revaluations = (sqlite.prepare(`
    SELECT fr.id, fr.revaluation_number AS number, SUM(jl.debit_minor - jl.credit_minor) AS balance
    FROM fx_revaluations fr
    INNER JOIN journal_entries je ON je.source_id = fr.id AND je.source_type IN ('fx_revaluation', 'fx_revaluation_reversal', 'fx_revaluation_void', 'fx_revaluation_reversal_void') AND je.status = 'posted' AND je.date <= ?
    INNER JOIN journal_lines jl ON jl.journal_entry_id = je.id AND jl.account_id = ?
    GROUP BY fr.id HAVING balance <> 0 ORDER BY fr.date, fr.revaluation_number
  `).all(asOf, account.id) as { id: string; number: string; balance: number }[]).map(({ id, number, balance }) => ({ id, number, amountMinor: sign * balance }));
  return { id: account.id, name: account.name, balance: sign * row.balance, revaluations };
}

function tieOut(subledgerMinor: number, control: ReturnType<typeof controlBalance>): AgingTieOut {
  return {
    controlAccountId: control.id,
    controlAccountName: control.name,
    subledgerMinor,
    revaluations: control.revaluations,
    glMinor: control.balance,
    differenceMinor: addMinor([subledgerMinor, ...control.revaluations.map((run) => run.amountMinor), -control.balance]),
  };
}

export type AgingParty = { id: string; name: string; totalMinor: number; rows: AgingRow[] };

/** The report customer by customer (or supplier): what each owes in all, and what they come to apart from those in credit. */
export function agingByParty(rows: readonly AgingRow[]) {
  const parties = [...Map.groupBy(rows, (row) => row.party_id)].map(([id, own]): AgingParty => ({ id, name: own[0].party_name, totalMinor: addMinor(own.map((row) => row.base_carrying_minor)), rows: own }));
  const sum = (sign: 1 | -1) => addMinor(parties.filter((party) => sign * party.totalMinor > 0).map((party) => party.totalMinor));
  return { parties, owedMinor: sum(1), creditsMinor: sum(-1) };
}

export function getReceivablesAging(
  businessId: string,
  userId: string,
  asOfDate?: string | null,
  options: AgingOptions = {},
): AgingReport {
  const { sqlite } = getBusinessDb(businessId, userId);
  const asOf = resolveAsOfDate(asOfDate);
  const cutoff = options.includeFutureDated ? "9999-12-31" : asOf;
  const liveInvoice = liveAtSql("i", "sales_invoice_void");
  const liveReceipt = liveAtSql("r", "receipt_void");
  const liveCredit = liveAtSql("cn", "sales_credit_note_void");
  const liveRefund = liveAtSql("cr", "customer_refund_void");
  const rows = sqlite.prepare(`
    WITH refund_use AS (
      SELECT cr.credit_note_id, cr.receipt_id, cr.amount_minor AS foreign_minor, cr.released_carrying_amount_minor AS base_minor
      FROM ${REFUND_LINES.customer} cr
      WHERE cr.date <= @asOf AND ${liveRefund}
    ),
    receipt_alloc AS (
      SELECT ra.receipt_id, ra.sales_invoice_id, r.customer_id = i.customer_id AS same_party,
        COALESCE(ra.foreign_amount_allocated, ra.amount_minor) AS foreign_minor,
        COALESCE(ra.base_carrying_amount_released, ra.amount_minor) AS released_minor,
        COALESCE(ra.settlement_base_amount, ra.base_carrying_amount_released, ra.amount_minor) AS settlement_minor
      FROM receipt_allocations ra
      INNER JOIN receipts r ON r.id = ra.receipt_id
      INNER JOIN sales_invoices i ON i.id = ra.sales_invoice_id
      WHERE r.date <= @asOf AND ${liveReceipt}
        AND ${laterDateSql("i.invoice_date", "r.date")} <= @asOf AND ${liveInvoice}
    ),
    credit_alloc AS (
      SELECT scna.credit_note_id, scna.sales_invoice_id, cn.customer_id = i.customer_id AS same_party,
        COALESCE(scna.foreign_amount_allocated, scna.amount_minor) AS foreign_minor,
        COALESCE(scna.base_carrying_amount_released, scna.amount_minor) AS released_minor,
        ${noteSettledAtSql("cn", "scna", "COALESCE(scna.settlement_base_amount, scna.base_carrying_amount_released, scna.amount_minor)", "sales_credit_note_allocation")} AS settlement_minor
      FROM sales_credit_note_allocations scna
      INNER JOIN sales_credit_notes cn ON cn.id = scna.credit_note_id
      INNER JOIN sales_invoices i ON i.id = scna.sales_invoice_id
      WHERE cn.date <= @asOf AND ${liveCredit}
        AND ${laterDateSql("i.invoice_date", "cn.date")} <= @asOf AND ${liveInvoice}
    )
    SELECT 'invoice' AS document_kind, c.id AS party_id, c.name AS party_name, i.id AS document_id,
      i.invoice_number AS document_number, i.invoice_date AS document_date, COALESCE(NULLIF(i.due_date, ''), i.invoice_date) AS due_date,
      i.currency_code,
      i.total_minor
        - COALESCE((SELECT SUM(foreign_minor) FROM receipt_alloc WHERE sales_invoice_id = i.id AND same_party), 0)
        - COALESCE((SELECT SUM(foreign_minor) FROM credit_alloc WHERE sales_invoice_id = i.id AND same_party), 0) AS foreign_open_minor,
      i.base_total_minor
        - COALESCE((SELECT SUM(released_minor) FROM receipt_alloc WHERE sales_invoice_id = i.id AND same_party), 0)
        - COALESCE((SELECT SUM(released_minor) FROM credit_alloc WHERE sales_invoice_id = i.id AND same_party), 0) AS base_carrying_minor
    FROM sales_invoices i INNER JOIN customers c ON c.id = i.customer_id
    WHERE i.invoice_date <= @asOf AND ${liveInvoice} ${currencySql("i", options)}
    UNION ALL
    SELECT 'receipt', c.id, c.name, r.id, r.receipt_number, r.date, r.date, r.currency_code,
      -(r.amount_minor + r.closed_minor - COALESCE((SELECT SUM(foreign_minor) FROM receipt_alloc WHERE receipt_id = r.id AND same_party), 0)
        - COALESCE((SELECT SUM(foreign_minor) FROM refund_use WHERE receipt_id = r.id), 0)),
      -(r.base_amount_minor + r.base_closed_minor - COALESCE((SELECT SUM(${heldByParty}) FROM receipt_alloc WHERE receipt_id = r.id), 0)
        - COALESCE((SELECT SUM(base_minor) FROM refund_use WHERE receipt_id = r.id), 0))
    FROM receipts r INNER JOIN customers c ON c.id = r.customer_id
    WHERE r.date <= @asOf AND ${liveReceipt} ${currencySql("r", options)}
    UNION ALL
    SELECT 'credit_note', c.id, c.name, cn.id, cn.credit_note_number, cn.date, cn.date, cn.currency_code,
      -(cn.total_minor - COALESCE((SELECT SUM(foreign_minor) FROM credit_alloc WHERE credit_note_id = cn.id AND same_party), 0)
        - COALESCE((SELECT SUM(foreign_minor) FROM refund_use WHERE credit_note_id = cn.id), 0)),
      -(cn.base_total_minor - COALESCE((SELECT SUM(${heldByParty}) FROM credit_alloc WHERE credit_note_id = cn.id), 0)
        - COALESCE((SELECT SUM(base_minor) FROM refund_use WHERE credit_note_id = cn.id), 0))
    FROM sales_credit_notes cn INNER JOIN customers c ON c.id = cn.customer_id
    WHERE cn.date <= @asOf AND ${liveCredit} ${currencySql("cn", options)}
  `).all({ asOf: cutoff }) as RawRow[];

  const open = rows
    .filter(hasBalance)
    .sort(byPartyThenDue);
  const finished = finish(asOf, open);
  const subledger = finished.rows.reduce((sum, row) => sum + row.base_carrying_minor, 0);
  return { asOfDate: asOf, ...finished, tieOut: tieOut(subledger, controlBalance(sqlite, "accounts_receivable_account_id", asOf, "debit")) };
}

/** What customers owe today, invoice by invoice: the ageing's documents without the credits. */
export const openInvoicesToday = (businessId: string, userId: string) =>
  getReceivablesAging(businessId, userId).rows.filter((row) => row.document_kind === "invoice" && row.foreign_open_minor > 0);

export function getPayablesAging(
  businessId: string,
  userId: string,
  asOfDate?: string | null,
  options: AgingOptions = {},
): AgingReport {
  const { sqlite } = getBusinessDb(businessId, userId);
  const asOf = resolveAsOfDate(asOfDate);
  const cutoff = options.includeFutureDated ? "9999-12-31" : asOf;
  const liveInvoice = liveAtSql("pi", "purchase_invoice_void");
  const livePayment = liveAtSql("sp", "supplier_payment_void");
  const liveDebit = liveAtSql("dn", "debit_note_void");
  const liveRefund = liveAtSql("sr", "supplier_refund_void");
  const rows = sqlite.prepare(`
    WITH refund_use AS (
      SELECT sr.debit_note_id, sr.supplier_payment_id, sr.amount_minor AS foreign_minor, sr.released_carrying_amount_minor AS base_minor
      FROM ${REFUND_LINES.supplier} sr
      WHERE sr.date <= @asOf AND ${liveRefund}
    ),
    payment_alloc AS (
      SELECT spa.payment_id, spa.purchase_invoice_id, sp.supplier_id = pi.supplier_id AS same_party,
        COALESCE(spa.foreign_amount_allocated, spa.amount_minor) AS foreign_minor,
        COALESCE(spa.base_carrying_amount_released, spa.amount_minor) AS released_minor,
        COALESCE(spa.settlement_base_amount, spa.base_carrying_amount_released, spa.amount_minor) AS settlement_minor
      FROM supplier_payment_allocations spa
      INNER JOIN supplier_payments sp ON sp.id = spa.payment_id
      INNER JOIN purchase_invoices pi ON pi.id = spa.purchase_invoice_id
      WHERE sp.date <= @asOf AND ${livePayment}
        AND ${laterDateSql("pi.invoice_date", "sp.date")} <= @asOf AND ${liveInvoice}
    ),
    debit_alloc AS (
      SELECT dna.debit_note_id, dna.purchase_invoice_id, dn.supplier_id = pi.supplier_id AS same_party, dna.amount_minor AS foreign_minor,
        dna.base_carrying_amount_released AS released_minor,
        ${noteSettledAtSql("dn", "dna", "COALESCE(dna.settlement_base_amount, dna.base_carrying_amount_released)", "debit_note_allocation")} AS settlement_minor
      FROM debit_note_allocations dna
      INNER JOIN debit_notes dn ON dn.id = dna.debit_note_id
      INNER JOIN purchase_invoices pi ON pi.id = dna.purchase_invoice_id
      WHERE dn.debit_note_date <= @asOf AND ${liveDebit}
        AND ${laterDateSql("pi.invoice_date", "dn.debit_note_date")} <= @asOf AND ${liveInvoice}
    )
    SELECT 'invoice' AS document_kind, s.id AS party_id, s.name AS party_name, pi.id AS document_id,
      pi.internal_number AS document_number, NULLIF(TRIM(pi.supplier_invoice_number), '') AS supplier_number, pi.invoice_date AS document_date, COALESCE(NULLIF(pi.due_date, ''), pi.invoice_date) AS due_date,
      pi.currency_code,
      pi.total_minor
        - COALESCE((SELECT SUM(foreign_minor) FROM payment_alloc WHERE purchase_invoice_id = pi.id AND same_party), 0)
        - COALESCE((SELECT SUM(foreign_minor) FROM debit_alloc WHERE purchase_invoice_id = pi.id AND same_party), 0) AS foreign_open_minor,
      pi.base_total_minor
        - COALESCE((SELECT SUM(released_minor) FROM payment_alloc WHERE purchase_invoice_id = pi.id AND same_party), 0)
        - COALESCE((SELECT SUM(released_minor) FROM debit_alloc WHERE purchase_invoice_id = pi.id AND same_party), 0) AS base_carrying_minor
    FROM purchase_invoices pi INNER JOIN suppliers s ON s.id = pi.supplier_id
    WHERE pi.invoice_date <= @asOf AND ${liveInvoice} ${currencySql("pi", options)}
    UNION ALL
    SELECT 'payment', s.id, s.name, sp.id, sp.payment_number, NULL, sp.date, sp.date, sp.currency_code,
      -(sp.amount_minor + sp.closed_minor - COALESCE((SELECT SUM(foreign_minor) FROM payment_alloc WHERE payment_id = sp.id AND same_party), 0)
        - COALESCE((SELECT SUM(foreign_minor) FROM refund_use WHERE supplier_payment_id = sp.id), 0)),
      -(sp.base_amount_minor + sp.base_closed_minor - COALESCE((SELECT SUM(${heldByParty}) FROM payment_alloc WHERE payment_id = sp.id), 0)
        - COALESCE((SELECT SUM(base_minor) FROM refund_use WHERE supplier_payment_id = sp.id), 0))
    FROM supplier_payments sp INNER JOIN suppliers s ON s.id = sp.supplier_id
    WHERE sp.date <= @asOf AND ${livePayment} ${currencySql("sp", options)}
    UNION ALL
    SELECT 'debit_note', s.id, s.name, dn.id, dn.debit_note_number, NULL, dn.debit_note_date, dn.debit_note_date, dn.currency_code,
      -(dn.total_minor - COALESCE((SELECT SUM(foreign_minor) FROM debit_alloc WHERE debit_note_id = dn.id AND same_party), 0)
        - COALESCE((SELECT SUM(foreign_minor) FROM refund_use WHERE debit_note_id = dn.id), 0)),
      -(dn.base_total_minor - COALESCE((SELECT SUM(${heldByParty}) FROM debit_alloc WHERE debit_note_id = dn.id), 0)
        - COALESCE((SELECT SUM(base_minor) FROM refund_use WHERE debit_note_id = dn.id), 0))
    FROM debit_notes dn INNER JOIN suppliers s ON s.id = dn.supplier_id
    WHERE dn.debit_note_date <= @asOf AND ${liveDebit} ${currencySql("dn", options)}
  `).all({ asOf: cutoff }) as RawRow[];

  const open = rows
    .filter(hasBalance)
    .sort(byPartyThenDue);
  const finished = finish(asOf, open);
  const subledger = finished.rows.reduce((sum, row) => sum + row.base_carrying_minor, 0);
  return { asOfDate: asOf, ...finished, tieOut: tieOut(subledger, controlBalance(sqlite, "accounts_payable_account_id", asOf, "credit")) };
}

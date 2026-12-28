/**
 * Randomized (property-based style) stress test for party credit.
 *
 * Each run creates fresh customers / suppliers in AED or USD (USD with manual
 * rates on several dates so realized FX occurs) and applies ~25 random
 * operations: invoices / bills, receipts / payments with random (sometimes
 * over-) allocations, applying credit, refunds of one or more credits, editing
 * receipts, payments and refunds, voiding refunds, removing
 * allocations, voiding payments / invoices, and credit / debit notes (sometimes
 * larger than the open balance so they carry credit). Business-rule rejections
 * are counted; any other thrown error is a failure. Invariants are checked
 * after every operation; a failure prints the seed and the operation log.
 *
 *   SEED=123 RUNS=300 OPS=25 BUDGET_MS=150000 node ... --test tests/accounting/customer-credit-property.test.ts
 *
 * Known failures (see `KNOWN_*` below) are kept as counted observations, not
 * assertions, so the suite stays green for invariants that hold. Set STRICT=1
 * to turn them into failures (and to stop steering around them).
 *
 * Fixed while this test was written (keep as regressions): foreign supplier
 * credit applications booked realized FX with the wrong sign
 * (creditAllocationFxLines), and applying receipt / payment credit to a
 * document it was already allocated to hit the UNIQUE(payment, document)
 * constraint as an SqliteError.
 *
 * Past as-of tie-out checks: voids reverse on business "today" (2026), before
 * these 2035 documents, so a past as-of date earlier than a voided document is
 * no longer checked once that void happens.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-customer-credit-prop-")),
  BETTER_AUTH_SECRET: "customer-credit-property-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createInvoice, voidInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { createReceipt, updateReceipt, voidReceipt, receiptConfig } = await import("../../src/modules/receipts/receipt-service");
const { savePurchaseInvoice, voidPurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { createSupplierPayment, updateSupplierPayment, voidSupplierPayment, supplierPaymentConfig } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { saveCreditNote, voidCreditNote, creditableInvoiceAmount } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { saveDebitNote, voidDebitNote, debitableBillAmount } = await import("../../src/modules/debit-notes/debit-note-service");
const { getReceivablesAging, getPayablesAging } = await import("../../src/modules/reports/aging-service");
const { getComparativeBalanceSheet, getTrialBalance } = await import("../../src/modules/reports/report-service");
const { getOpenState } = await import("../../src/modules/settlement/settlement-service");
const {
  applyPartyCredit, getCreditState, getPartyCreditOverview,
  removeCreditAllocation, voidCustomerRefund, voidSupplierRefund, getCreditActivity,
} = await import("../../src/modules/settlement/party-credit-service");

const { createRefund, updateRefund } = await import("../../src/modules/settlement/refund-service");

const { createBusiness } = await import("../../src/core/businesses/business-service");

const seeded = await seedDemoData();
const adminId = seeded.admin.id;
type Settings = { ar: string; ap: string; sales: string; bank: string; expense: string };
let businessId = seeded.business.id;
let sqlite = getBusinessDb(businessId, adminId).sqlite;
let settings = {} as Settings;
/**
 * The aging report is quadratic in the number of documents (correlated
 * subqueries over its CTEs), so a fresh business every few runs keeps the
 * after-every-operation checks fast.
 */
function switchBusiness(id: string) {
  businessId = id;
  sqlite = getBusinessDb(businessId, adminId).sqlite;
  settings = sqlite.prepare(`
    SELECT accounts_receivable_account_id AS ar, accounts_payable_account_id AS ap,
      default_sales_account_id AS sales, default_bank_account_id AS bank,
      default_purchase_expense_account_id AS expense
    FROM business_accounting_settings WHERE id = 'default'
  `).get() as Settings;
  for (const [rateDate, rateToBase] of USD_RATES) {
    saveExchangeRate(businessId, adminId, { currencyCode: "USD", rateDate, rateToBase, source: "Manual", sourceReference: "property test" });
  }
}
let businessCount = 0;
const freshBusiness = () => switchBusiness(createBusiness({
  name: `Property Credit ${++businessCount}`, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1,
} as never, adminId).id);

// ---------------------------------------------------------------- PRNG
const SEED = Number(process.env.SEED ?? Math.floor(Math.random() * 2 ** 31));
const RUNS = Number(process.env.RUNS ?? 400);
const OPS = Number(process.env.OPS ?? 25);
// Short by default so the regular suite stays quick; raise BUDGET_MS for a deep run.
const BUDGET_MS = Number(process.env.BUDGET_MS ?? 30_000);
const STRICT = process.env.STRICT === "1";
const RUNS_PER_BUSINESS = Number(process.env.RUNS_PER_BUSINESS ?? 10);

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(SEED);
const int = (lo: number, hi: number) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = <T,>(items: T[]): T | undefined => (items.length ? items[Math.floor(rng() * items.length)] : undefined);
const chance = (p: number) => rng() < p;
const money = (minor: number) => (Math.max(1, Math.round(minor)) / 100).toFixed(2);

// ---------------------------------------------------------------- dates & rates
const DAY = 86_400_000;
const START = Date.parse("2035-01-01T00:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const USD_RATES: Array<[string, string]> = [
  ["2035-01-01", "3.600000"], ["2035-02-15", "3.700000"], ["2035-04-01", "3.550000"],
  ["2035-06-01", "3.680000"], ["2035-08-01", "3.620000"], ["2035-10-01", "3.750000"],
  ["2035-11-15", "3.580000"],
];
function rateFields(currency: string, date: string): Record<string, string> {
  if (currency === "AED") return {};
  const [rateDate, rate] = [...USD_RATES].reverse().find(([d]) => d <= date) ?? USD_RATES[0];
  return { currencyCode: "USD", exchangeRateToBase: rate, exchangeRateDate: rateDate, exchangeRateSource: "Manual" };
}

// ---------------------------------------------------------------- error classification
const rejections = new Map<string, number>();
const opCounts = new Map<string, number>();
/** A message is an expected business-rule rejection unless it looks like a crash. */
function isUnexpected(error: unknown) {
  if (!(error instanceof Error)) return true;
  if (error.constructor !== Error) return true; // TypeError, RangeError, ZodError, SqliteError...
  if ((error as { code?: string }).code?.startsWith("SQLITE")) return true;
  return /SQLITE|constraint|undefined|Cannot read|is not a function|journal entry could not be found|NaN|Infinity/i.test(error.message);
}
const normalize = (message: string) => message
  .replace(/\b[A-Z]{2,4}-?\d[\w-]*/g, "#")
  .replace(/(AED|USD) [\d,.]+/g, "$1 n")
  .replace(/\d{4}-\d{2}-\d{2}/g, "<date>");

// ---------------------------------------------------------------- run state
type Side = "customer" | "supplier";
type Doc = { side: Side; id: string; partyId: string; date: string; currency: string };
type Source = { side: Side; kind: "payment" | "note"; id: string; partyId: string; date: string; currency: string; sourceDocId?: string; rateDate?: string };
type Refund = { side: Side; id: string };
type Run = {
  index: number;
  currency: string;
  parties: Record<Side, string[]>;
  docs: Doc[];
  sources: Source[];
  refunds: Refund[];
  cursor: number;
  log: string[];
  baseline: { ar: number; ap: number; bs: number; past: Map<string, { ar: number; ap: number }> };
  pastEnabled: Map<string, boolean>;
};

const arGap = (asOf = "9999-12-30") => getReceivablesAging(businessId, adminId, asOf).tieOut.differenceMinor;
const apGap = (asOf = "9999-12-30") => getPayablesAging(businessId, adminId, asOf).tieOut.differenceMinor;
function bsImbalance(throughDate = "9999-12-31") {
  const bs = getComparativeBalanceSheet(businessId, adminId, [{ label: "x", throughDate }]);
  const total = (type: string) => bs.accounts.filter((row) => row.type === type).reduce((sum, row) => sum + row.amountsMinor[0], 0);
  return total("asset") - total("liability") - total("equity") - bs.retainedEarningsMinor[0];
}
const configFor = (side: Side) => (side === "customer" ? receiptConfig : supplierPaymentConfig);
const docTable = (side: Side) => (side === "customer" ? "sales_invoices" : "purchase_invoices");
const docStatus = (doc: Doc) => (sqlite.prepare(`SELECT document_status AS s, invoice_date AS d FROM ${docTable(doc.side)} WHERE id = ?`).get(doc.id) as { s: string; d: string });
function partyLedger(side: Side, partyId: string) {
  const column = side === "customer" ? "customer_id" : "supplier_id";
  const account = side === "customer" ? settings.ar : settings.ap;
  const row = sqlite.prepare(`
    SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) AS balance FROM journal_lines jl
    INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
    WHERE jl.account_id = ? AND jl.${column} = ?
  `).get(account, partyId) as { balance: number };
  return side === "customer" ? row.balance : -row.balance;
}

// ---------------------------------------------------------------- invariants
type Failure = { invariant: string; detail: string; run: number; log: string[] };
const failures: Failure[] = [];
/**
 * Known, diagnosed failures. They are counted and printed but not asserted
 * (STRICT=1 asserts them too). Remove an entry once its cause is fixed.
 *
 * (Fixed) rounding residue: applying receipt / payment credit used to value the
 *   credit at convertToBase(amount, payment rate), so after a refund or a removed
 *   allocation the pieces no longer added up to the payment's base. It now consumes
 *   the credit's remaining base proportionally; invariants 5 and 6 are exact again
 *   except for the debit-note case below.
 * (Fixed) debit-note rate: a foreign debit note used to release its own base
 *   from its bill and book no realized FX. It now reverses at the bill's rate and
 *   releases the bill's remaining carrying (difference to realized FX), so debit
 *   notes are generated at their own date's rate and checked exactly.
 * (Fixed) early payments: a receipt / payment allocated to a document dated
 *   after it books that allocation's realized FX on the document's date, so the
 *   tie-out holds at every past as-of date too.
 */
const observed = new Map<string, { count: number; first: Failure; known: boolean }>();

function fail(run: Run, invariant: string, detail: string, known = false) {
  const failure = { invariant, detail, run: run.index, log: [...run.log] };
  failureEvents++;
  const key = known ? `${invariant} (known)` : invariant;
  const seen = observed.get(key);
  if (seen) seen.count += 1; else observed.set(key, { count: 1, first: failure, known });
  if (!known || STRICT) failures.push(failure);
  return failure;
}

function checkInvariants(run: Run) {
  const before = failuresInRun();
  // (1) AR / AP aging tie-out unchanged at the far-future date, and at past dates
  // while those are well defined (see `pastEnabled`).
  const arReport = getReceivablesAging(businessId, adminId, "9999-12-30");
  const apReport = getPayablesAging(businessId, adminId, "9999-12-30");
  const ar = arReport.tieOut.differenceMinor; const ap = apReport.tieOut.differenceMinor;
  if (ar !== run.baseline.ar) fail(run, "1-ar-tieout", `AR gap ${run.baseline.ar} -> ${ar}`);
  if (ap !== run.baseline.ap) fail(run, "1-ap-tieout", `AP gap ${run.baseline.ap} -> ${ap}`);
  for (const [asOf, base] of run.baseline.past) {
    if (!run.pastEnabled.get(asOf)) continue;
    const pa = arGap(asOf); const pp = apGap(asOf);
    if (pa !== base.ar) fail(run, "1-ar-tieout-past", `AR gap at ${asOf} ${base.ar} -> ${pa}`);
    if (pp !== base.ap) fail(run, "1-ap-tieout-past", `AP gap at ${asOf} ${base.ap} -> ${pp}`);
  }

  // (2) credit sources: never over-used, and fully-used credit carries no base residue.
  for (const source of run.sources) {
    const state = getCreditState(sqlite, source.side, source.kind, source.id);
    if (!state || state.documentStatus !== "posted") continue;
    const raw = state.totalMinor - state.allocatedMinor - state.refundedMinor;
    if (raw < 0) fail(run, "2-overused", `${source.side} ${source.kind} ${state.number} total ${state.totalMinor} alloc ${state.allocatedMinor} refunded ${state.refundedMinor}`);
    if (state.allocatedMinor + state.refundedMinor + state.unallocatedMinor !== state.totalMinor) {
      fail(run, "2-sum", `${state.number} ${state.allocatedMinor}+${state.refundedMinor}+${state.unallocatedMinor} != ${state.totalMinor}`);
    }
    if (state.unallocatedMinor === 0 && state.unallocatedBaseMinor !== 0) {
      fail(run, "2-base-residue", `${state.number} fully used but ${state.unallocatedBaseMinor} base left`);
    }
  }

  // (3) open balances never negative (and a settled document carries no base).
  for (const doc of run.docs) {
    const open = getOpenState(sqlite, configFor(doc.side), doc.id);
    if (open.foreign_open_minor < 0) fail(run, "3-negative-open", `${doc.side} doc ${doc.id} open ${open.foreign_open_minor}`);
    if (docStatus(doc).s === "posted" && open.foreign_open_minor === 0 && open.base_carrying_minor !== 0) {
      fail(run, "3-settled-base-residue", `${doc.side} doc ${doc.id} settled but carries ${open.base_carrying_minor}`);
    }
  }

  // (4) the books balance.
  const tb = getTrialBalance(businessId, adminId);
  if (tb.debitMinor !== tb.creditMinor) fail(run, "4-trial-balance", `${tb.debitMinor} != ${tb.creditMinor}`);
  const imbalance = bsImbalance();
  if (imbalance !== run.baseline.bs) fail(run, "4-balance-sheet", `imbalance ${run.baseline.bs} -> ${imbalance}`);

  // (5) per party: ledger == open carrying − unallocated credit; (6) overview == aging credit rows.
  const arRows = arReport.rows; const apRows = apReport.rows;
  for (const side of ["customer", "supplier"] as const) {
    for (const partyId of run.parties[side]) {
      const docs = run.docs.filter((d) => d.side === side && d.partyId === partyId && docStatus(d).s === "posted");
      const carrying = docs.reduce((sum, d) => sum + getOpenState(sqlite, configFor(side), d.id).base_carrying_minor, 0);
      const credits = run.sources.filter((s) => s.side === side && s.partyId === partyId)
        .map((s) => getCreditState(sqlite, side, s.kind, s.id))
        .filter((s) => s?.documentStatus === "posted")
        .reduce((sum, s) => sum + s!.unallocatedBaseMinor, 0);
      const ledger = partyLedger(side, partyId);
      if (ledger !== carrying - credits) {
        fail(run, `5-party-ledger-${side}`, `${side} ${partyId}: ledger ${ledger} != carrying ${carrying} - credit ${credits}`,
          false);
      }

      const overview = getPartyCreditOverview(businessId, adminId, side, partyId).totalBaseMinor;
      const agingCredit = -(side === "customer" ? arRows : apRows)
        .filter((row) => row.party_id === partyId && row.document_kind !== "invoice")
        .reduce((sum, row) => sum + row.base_carrying_minor, 0);
      if (overview !== agingCredit) {
        fail(run, `6-overview-vs-aging-${side}`, `${side} ${partyId}: overview ${overview} != aging credit ${agingCredit}`,
          false);
      }
    }
  }
  return failuresInRun() > before;
}
let failureEvents = 0;
const failuresInRun = () => failureEvents;

// ---------------------------------------------------------------- operations
function nextDate(run: Run) {
  run.cursor += int(0, 6) * DAY;
  if (chance(0.15)) return iso(Math.max(START, run.cursor - int(1, 25) * DAY)); // out of order
  return iso(run.cursor);
}
let billCounter = 0;
const openOf = (doc: Doc) => getOpenState(sqlite, configFor(doc.side), doc.id).foreign_open_minor;
const currencyOf = (run: Run) => run.currency;
const randomSide = (): Side => (chance(0.55) ? "customer" : "supplier");

function createDoc(run: Run, side: Side) {
  const partyId = pick(run.parties[side])!;
  const cur = currencyOf(run);
  const date = nextDate(run);
  const amount = money(int(1_000, 200_000));
  run.log.push(`${side === "customer" ? "invoice" : "bill"}(${partyId.slice(0, 4)}, ${date}, ${amount})`);
  let id: string;
  if (side === "customer") {
    id = createInvoice(businessId, adminId, {
      customerId: partyId, invoiceDate: date, taxDate: date, dueDate: date, ...rateFields(cur, date),
      lines: [{ description: "Work", quantity: "1", unitPrice: amount, salesAccountId: settings.sales, taxCodeId: "tax-out-of-scope" }],
    } as never, "post") as unknown as string;
  } else {
    id = savePurchaseInvoice(businessId, adminId, {
      supplierId: partyId, supplierInvoiceNumber: `PROP-${SEED}-${++billCounter}`, invoiceDate: date, taxDate: date, dueDate: date,
      ...rateFields(cur, date),
      lines: [{ description: "Supplies", quantity: "1", unitPrice: amount, expenseAccountId: settings.expense, taxCodeId: "tax-out-of-scope" }],
    } as never, "post") as unknown as string;
  }
  run.docs.push({ side, id, partyId, date, currency: cur });
  run.log[run.log.length - 1] += ` -> doc#${run.docs.length - 1}`;
}

function createPayment(run: Run, side: Side) {
  const partyId = pick(run.parties[side])!;
  const cur = currencyOf(run);
  const date = nextDate(run);
  const candidates = run.docs.filter((d) => d.side === side && d.partyId === partyId);
  const allocations: Array<{ invoiceId: string; amount: string }> = [];
  for (const doc of candidates) {
    if (allocations.length >= 2 || !chance(0.5)) continue;
    const open = Math.max(1, openOf(doc));
    allocations.push({ invoiceId: doc.id, amount: money(chance(0.7) ? open : int(1, Math.ceil(open * 1.1))) });
  }
  const allocated = allocations.reduce((sum, a) => sum + Math.round(Number(a.amount) * 100), 0);
  const amountMinor = allocations.length === 0 ? int(1_000, 150_000)
    : chance(0.4) ? allocated + int(1, 50_000) : chance(0.1) ? Math.max(1, allocated - int(1, 1_000)) : allocated;
  const amount = money(amountMinor);
  run.log.push(`${side === "customer" ? "receipt" : "payment"}(${partyId.slice(0, 4)}, ${date}, ${amount}, [${allocations.map((a) => `doc#${run.docs.findIndex((d) => d.id === a.invoiceId)}:${a.amount}`).join(", ")}])`);
  const input = { [side === "customer" ? "customerId" : "supplierId"]: partyId, date, bankAccountId: settings.bank, amount, allocations, ...rateFields(cur, date) };
  if (cur !== "AED") Object.assign(input, { currencyCode: cur });
  const result = side === "customer"
    ? createReceipt(businessId, adminId, input as never)
    : createSupplierPayment(businessId, adminId, input as never);
  run.sources.push({ side, kind: "payment", id: result.id, partyId, date, currency: cur });
  run.log[run.log.length - 1] += ` -> src#${run.sources.length - 1}`;
}

/** Mostly a source that still has credit, sometimes any (to provoke rejections). */
function creditSource(run: Run) {
  const withCredit = run.sources.filter((s) => (getCreditState(sqlite, s.side, s.kind, s.id)?.unallocatedMinor ?? 0) > 0 && getCreditState(sqlite, s.side, s.kind, s.id)?.documentStatus === "posted");
  return chance(0.8) && withCredit.length ? pick(withCredit) : pick(run.sources);
}
function applyCredit(run: Run) {
  const source = creditSource(run); if (!source) return false;
  const candidates = run.docs.filter((d) => d.side === source.side && (d.partyId === source.partyId || chance(0.1)));
  const open = candidates.filter((d) => openOf(d) > 0);
  const doc = chance(0.8) && open.length ? pick(open) : pick(candidates);
  if (!doc) return false;
  const state = getCreditState(sqlite, source.side, source.kind, source.id)!;
  const docOpen = openOf(doc);
  const cap = Math.max(1, Math.min(state.unallocatedMinor, Math.max(docOpen, 1)));
  const amount = money(chance(0.6) ? cap : int(1, Math.ceil(cap * 1.15)));
  run.log.push(`apply(src#${run.sources.indexOf(source)}, doc#${run.docs.indexOf(doc)}, ${amount})`);
  const result = applyPartyCredit(businessId, adminId, source.side, { sourceKind: source.kind, sourceId: source.id, documentId: doc.id, amount });
  return result;
}

/** One to three credits of the same party as this one, each with an amount (sometimes too much). */
function refundLines(run: Run, source: Source) {
  const others = chance(0.4) ? run.sources.filter((s) => s !== source && s.side === source.side && s.partyId === source.partyId && getCreditState(sqlite, s.side, s.kind, s.id)?.documentStatus === "posted") : [];
  const sources = [source, ...others.slice(0, 2)];
  const lines = sources.map((s) => {
    const left = getCreditState(sqlite, s.side, s.kind, s.id)!.unallocatedMinor;
    return { sourceKind: s.kind, sourceId: s.id, amount: money(chance(0.5) ? Math.max(1, left) : int(1, Math.max(1, Math.ceil(left * 1.1)))) };
  }).filter((line, index) => index === 0 || line.amount !== "0.01");
  return { lines, earliest: sources.map((s) => s.date).sort().at(-1)!, text: lines.map((line) => `src#${run.sources.findIndex((s) => s.id === line.sourceId)}:${line.amount}`).join(", ") };
}

function refund(run: Run) {
  const source = creditSource(run); if (!source) return false;
  const { lines, earliest, text } = refundLines(run, source);
  const date = chance(0.1) ? iso(Date.parse(`${source.date}T00:00:00Z`) - DAY) : [nextDate(run), earliest].sort().at(-1)!;
  run.log.push(`refund([${text}], ${date})`);
  const { id } = createRefund(businessId, adminId, source.side, { date, bankAccountId: settings.bank, lines, ...rateFields(source.currency, date) } as never);
  run.refunds.push({ side: source.side, id });
  run.log[run.log.length - 1] += ` -> ref#${run.refunds.length - 1}`;
  return true;
}

function editRefund(run: Run) {
  const target = pick(run.refunds); if (!target) return false;
  const line = sqlite.prepare(target.side === "customer"
    ? "SELECT COALESCE(credit_note_id, receipt_id) AS id FROM customer_refund_lines WHERE refund_id = ? ORDER BY position"
    : "SELECT COALESCE(debit_note_id, supplier_payment_id) AS id FROM supplier_refund_lines WHERE refund_id = ? ORDER BY position").get(target.id) as { id: string };
  const source = run.sources.find((s) => s.id === line.id)!;
  const { lines, earliest, text } = refundLines(run, source);
  const date = [nextDate(run), earliest].sort().at(-1)!;
  run.log.push(`editRefund(ref#${run.refunds.indexOf(target)}, [${text}], ${date})`);
  updateRefund(businessId, adminId, target.side, target.id, { date, bankAccountId: settings.bank, lines } as never);
  return true;
}

function voidRefund(run: Run) {
  const refund = pick(run.refunds); if (!refund) return false;
  const row = sqlite.prepare(`SELECT date FROM ${refund.side === "customer" ? "customer_refunds" : "supplier_refunds"} WHERE id = ?`).get(refund.id) as { date: string };
  run.log.push(`voidRefund(ref#${run.refunds.indexOf(refund)})`);
  if (refund.side === "customer") voidCustomerRefund(businessId, adminId, refund.id); else voidSupplierRefund(businessId, adminId, refund.id);
  return row.date;
}

function removeAllocation(run: Run) {
  const withApplications = run.sources.filter((s) => getCreditActivity(businessId, adminId, s.side, s.kind, s.id).applications.length > 0);
  const source = chance(0.85) && withApplications.length ? pick(withApplications) : pick(run.sources); if (!source) return false;
  const activity = getCreditActivity(businessId, adminId, source.side, source.kind, source.id);
  const others = activity.applications.filter((a) => !a.isSource);
  const application = chance(0.85) && others.length ? pick(others) : pick(activity.applications); if (!application) return false;
  run.log.push(`remove(src#${run.sources.indexOf(source)}, doc#${run.docs.findIndex((d) => d.id === application.documentId)}${application.isSource ? ", own source" : ""})`);
  removeCreditAllocation(businessId, adminId, source.side, source.kind, application.allocationId);
  checkNotesCover(run, source.side, [application.documentId]);
  return true;
}

/** The documents a payment is on; money coming off one lets its own note cover it, as far as its credit goes. */
const documentsOf = (source: Source) => getCreditActivity(businessId, adminId, source.side, source.kind, source.id).applications.map((row) => row.documentId);
function checkNotesCover(run: Run, side: Side, documentIds: string[]) {
  for (const id of documentIds) {
    const doc = run.docs.find((d) => d.side === side && d.id === id)!;
    if (docStatus(doc).s !== "posted" || openOf(doc) <= 0) continue;
    for (const note of run.sources.filter((s) => s.kind === "note" && s.sourceDocId === id)) {
      const state = getCreditState(sqlite, note.side, "note", note.id)!;
      if (state.documentStatus === "posted" && state.unallocatedMinor > 0) fail(run, "7-own-note-covers", `doc#${run.docs.indexOf(doc)} is open by ${openOf(doc)} while ${state.number} has ${state.unallocatedMinor} left`);
    }
  }
}

function editPayment(run: Run) {
  const source = pick(run.sources.filter((s) => s.kind === "payment")); if (!source) return false;
  const before = documentsOf(source);
  const candidates = run.docs.filter((d) => d.side === source.side && d.partyId === source.partyId);
  const allocations = candidates.filter(() => chance(0.4)).slice(0, 2).map((doc) => ({ invoiceId: doc.id, amount: money(int(1, Math.max(1, openOf(doc) + 5_000))) }));
  const amount = money(allocations.reduce((sum, a) => sum + Math.round(Number(a.amount) * 100), 0) + int(0, 20_000));
  const date = chance(0.5) ? source.date : nextDate(run);
  run.log.push(`editPayment(src#${run.sources.indexOf(source)}, ${date}, ${amount}, [${allocations.map((a) => `doc#${run.docs.findIndex((d) => d.id === a.invoiceId)}:${a.amount}`).join(", ")}])`);
  const input = { [source.side === "customer" ? "customerId" : "supplierId"]: source.partyId, date, bankAccountId: settings.bank, amount, allocations, ...rateFields(source.currency, source.rateDate ?? source.date) };
  if (source.side === "customer") updateReceipt(businessId, adminId, source.id, input as never); else updateSupplierPayment(businessId, adminId, source.id, input as never);
  source.rateDate ??= source.date;
  source.date = date;
  checkNotesCover(run, source.side, before);
  return true;
}

function voidPayment(run: Run) {
  const source = pick(run.sources.filter((s) => s.kind === "payment")); if (!source) return false;
  run.log.push(`voidPayment(src#${run.sources.indexOf(source)})`);
  const documents = documentsOf(source);
  if (source.side === "customer") voidReceipt(businessId, adminId, source.id); else voidSupplierPayment(businessId, adminId, source.id);
  checkNotesCover(run, source.side, documents);
  return source.date;
}

function voidDoc(run: Run) {
  const doc = pick(run.docs); if (!doc) return false;
  run.log.push(`voidDoc(doc#${run.docs.indexOf(doc)})`);
  if (doc.side === "customer") voidInvoice(businessId, adminId, doc.id); else voidPurchaseInvoice(businessId, adminId, doc.id);
  return doc.date;
}

function createNote(run: Run) {
  const doc = pick(run.docs); if (!doc) return false;
  const creditable = doc.side === "customer" ? creditableInvoiceAmount(sqlite, doc.id) : debitableBillAmount(sqlite, doc.id);
  const open = Math.max(0, openOf(doc));
  const date = chance(0.1) ? doc.date : [nextDate(run), doc.date].sort().at(-1)!;
  // Sometimes more than is open (the excess stays as credit), sometimes all of it, rarely too much.
  const minor = chance(0.05) ? creditable + 100 : chance(0.4) ? Math.max(1, creditable) : int(1, Math.max(1, creditable));
  const amount = money(minor);
  run.log.push(`note(doc#${run.docs.indexOf(doc)}, ${date}, ${amount}) [open ${open}, creditable ${creditable}]`);
  let id: string;
  if (doc.side === "customer") {
    id = saveCreditNote(businessId, adminId, {
      customerId: doc.partyId, sourceInvoiceId: doc.id, date, reason: "Property test",
      lines: [{ description: "Credit", quantity: "1", unitPrice: amount, salesAccountId: settings.sales, taxCodeId: "tax-out-of-scope" }],
    } as never, "post") as unknown as string;
  } else {
    id = saveDebitNote(businessId, adminId, {
      supplierId: doc.partyId, purchaseInvoiceId: doc.id, date, currencyCode: doc.currency,
      // The client may send the note date's rate; a linked note uses its bill's.
      ...rateFields(doc.currency, date),
      lines: [{ description: "Debit", quantity: "1", unitPrice: amount, expenseAccountId: settings.expense, taxCodeId: "tax-out-of-scope" }],
    } as never, "post") as unknown as string;
  }
  run.sources.push({ side: doc.side, kind: "note", id, partyId: doc.partyId, date, currency: doc.currency, sourceDocId: doc.id });
  run.log[run.log.length - 1] += ` -> src#${run.sources.length - 1}`;
  return true;
}

function voidNote(run: Run) {
  const source = pick(run.sources.filter((s) => s.kind === "note")); if (!source) return false;
  run.log.push(`voidNote(src#${run.sources.indexOf(source)})`);
  if (source.side === "customer") voidCreditNote(businessId, adminId, source.id); else voidDebitNote(businessId, adminId, source.id);
  return source.date;
}

const operations: Array<[string, number, (run: Run) => unknown]> = [
  ["createDoc", 18, (run) => createDoc(run, randomSide())],
  ["createPayment", 16, (run) => createPayment(run, randomSide())],
  ["applyCredit", 14, applyCredit],
  ["refund", 9, refund],
  ["editRefund", 5, editRefund],
  ["editPayment", 6, editPayment],
  ["voidRefund", 5, voidRefund],
  ["removeAllocation", 10, removeAllocation],
  ["voidPayment", 6, voidPayment],
  ["voidDoc", 5, voidDoc],
  ["createNote", 10, createNote],
  ["voidNote", 5, voidNote],
];
const totalWeight = operations.reduce((sum, [, w]) => sum + w, 0);
function pickOperation() {
  let roll = rng() * totalWeight;
  for (const operation of operations) { roll -= operation[1]; if (roll < 0) return operation; }
  return operations[0];
}
/** Void operations post their reversal on business "today" (2026), before the 2035 documents. */
const VOIDS = new Set(["voidRefund", "voidPayment", "voidDoc", "voidNote"]);

// ---------------------------------------------------------------- driver
test(`randomized party-credit operations keep the books tied out (seed ${SEED})`, { timeout: 600_000 }, () => {
  console.log(`[customer-credit-property] SEED=${SEED} RUNS=${RUNS} OPS=${OPS}`);
  const started = Date.now();
  let runs = 0; let executed = 0; let unexpected = 0;
  for (let index = 0; index < RUNS && Date.now() - started < BUDGET_MS; index++) {
    if (index % RUNS_PER_BUSINESS === 0) { if (index === 0) switchBusiness(businessId); else freshBusiness(); }
    runs++;
    const currency = chance(0.5) ? "AED" : "USD";
    const tag = `${SEED}-${index}`;
    const run: Run = {
      index, currency,
      parties: {
        customer: [0, 1].map((n) => createCustomer(businessId, adminId, { name: `Prop C${n} ${tag}`, defaultCurrencyCode: currency } as never) as unknown as string),
        supplier: [0, 1].map((n) => createSupplier(businessId, adminId, { name: `Prop S${n} ${tag}` } as never) as unknown as string),
      },
      docs: [], sources: [], refunds: [],
      cursor: START + int(0, 300) * DAY,
      log: [`run ${index} ${currency}`],
      baseline: { ar: arGap(), ap: apGap(), bs: bsImbalance(), past: new Map() },
      pastEnabled: new Map(),
    };
    for (const offset of [5, 20, 45]) {
      const asOf = iso(run.cursor + offset * DAY);
      run.baseline.past.set(asOf, { ar: arGap(asOf), ap: apGap(asOf) });
      run.pastEnabled.set(asOf, true);
    }
    for (let step = 0; step < OPS; step++) {
      const [name, , operation] = pickOperation();
      const logLength = run.log.length;
      try {
        const outcome = operation(run);
        if (outcome === false) continue;
        executed++;
        opCounts.set(name, (opCounts.get(name) ?? 0) + 1);
        // A void reverses on "today" (2026): a past as-of date before the voided
        // document then sees the reversal but not the document. Stop checking it.
        if (VOIDS.has(name) && typeof outcome === "string") {
          for (const asOf of run.pastEnabled.keys()) if (outcome > asOf) run.pastEnabled.set(asOf, false);
        }
      } catch (error) {
        if (run.log.length === logLength) run.log.push(`${name}(<setup>)`);
        run.log[run.log.length - 1] += ` !! ${(error as Error).message}`;
        if (isUnexpected(error)) {
          unexpected++;
          fail(run, `unexpected-error:${name}`, `${(error as Error).constructor.name}: ${(error as Error).message}\n${(error as Error).stack?.split("\n").slice(1, 4).join("\n")}`);
        } else {
          const key = `${name}: ${normalize((error as Error).message)}`;
          rejections.set(key, (rejections.get(key) ?? 0) + 1);
        }
      }
      // Stop the run at its first broken invariant: the log is then the reproduction.
      if (checkInvariants(run)) break;
    }
  }

  console.log(`[customer-credit-property] runs=${runs} operations executed=${executed} unexpected errors=${unexpected} in ${Math.round((Date.now() - started) / 1000)}s`);
  console.log(`[customer-credit-property] by operation: ${JSON.stringify(Object.fromEntries(opCounts))}`);
  console.log("[customer-credit-property] rejections:");
  for (const [message, count] of [...rejections].sort((a, b) => b[1] - a[1])) console.log(`  ${String(count).padStart(5)}  ${message}`);
  for (const [invariant, { count, first }] of observed) {
    console.log(`[customer-credit-property] ${observed.get(invariant)!.known ? "KNOWN" : "FAILED"} ${invariant} x${count} (first in run ${first.run}): ${first.detail}`);
    console.log(`  log:\n    ${first.log.join("\n    ")}`);
  }
  assert.equal(failures.length, 0, `invariant failures (seed ${SEED}): ${[...new Set(failures.map((f) => f.invariant))].join(", ")}`);
});

import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { assertDocumentCapacity } from "@/core/permissions/document-caps";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { assertDateNotLocked } from "@/modules/accounting/services/financial-lock-service";
import { allocateNumber } from "@/modules/accounting/services/numbering-service";
import { addMinor } from "@/modules/accounting/calculations/money";
import { listAmendmentHistory, supersedePosting } from "@/modules/accounting/services/posting-amendment-service";
import { postTransaction, reverseTransaction, type JournalLineInput } from "@/modules/accounting/services/posting-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { recordDocumentTemplateInTransaction } from "@/modules/document-templates/template-service";
import { assertBankAcceptsCurrency } from "@/modules/banking/bank-currency";
import { assertSourceNotReconciled, releaseStatementMatchesForSource } from "@/modules/banking/matching-service";
import { convertToBase, parseCurrencyAmountToMinor, proportionalCarryingRelease } from "@/modules/currency/conversion";
import { resolveRateSnapshot, storedRateSnapshot, type RateSnapshot } from "@/modules/currency/validation";
import { receiptConfig } from "@/modules/receipts/receipt-service";
import { supplierPaymentConfig } from "@/modules/supplier-payments/supplier-payment-service";
import { formatMinor, getCreditState, sideSql, sourceSql, type CreditSourceKind, type PartySide } from "./credit-sources";
import { reapplySourceNotes, sourceDocumentsOf } from "./note-credit";
import { partyRefundInputSchema, refundInputSchema, type PartyRefundInput, type RefundData, type RefundInput } from "./party-credit-input";
import {
  createSettlementDocument,
  deleteDraftSettlementDocument,
  postPendingSettlementDocument,
  revertSettlementDocumentToDraft,
  submitOrPostDraftSettlementDocument,
  updateSettlementDocument,
  voidSettlementDocument,
  type SettlementDocumentDefinition,
} from "./settlement-document-service";
import type { SettlementEngine } from "./settlement-engine";

/**
 * Refunds: a customer's or supplier's unused credit paid back through a bank
 * or cash account. A refund is a document like a receipt or payment; its lines
 * say what it takes from each receipt / payment and credit / debit note.
 *
 * Customer refund: pays the credit out of the bank.
 *   Dr Accounts Receivable (each credit's carrying value) / Cr Bank (the amount at the refund's rate)
 * Supplier refund: receives the credit into the bank.
 *   Dr Bank (the amount at the refund's rate) / Cr Accounts Payable (each credit's carrying value)
 * The difference on each line is a realized exchange gain or loss. The amount
 * is converted once, as the bank does; the lines add up to it, the last one
 * taking the rounding.
 *
 * Only a posted refund uses credit. A draft, or one waiting for approval,
 * holds nothing back, so everything is checked again when it posts.
 */

const REFUND = {
  customer: { type: "customer_refund", numberKind: "customerRefund", label: "Customer refund", partyTable: "customers" },
  supplier: { type: "supplier_refund", numberKind: "supplierRefund", label: "Supplier refund", partyTable: "suppliers" },
} as const;

type RefundRow = {
  id: string; number: string; party_id: string; date: string; bank_account_id: string; amount_minor: number;
  currency_code: string; exchange_rate_to_base: string; exchange_rate_date: string; exchange_rate_source: string;
  base_amount_minor: number; document_status: "draft" | "pending_approval" | "posted" | "void";
};

type RefundShare = { kind: CreditSourceKind; sourceId: string; amountMinor: number };
/** A line as stored, with the number of the credit it takes from and the part of its value that is gone with it. */
type RefundLine = RefundShare & { number: string; carryingMinor: number };
type RefundTerms = { partyId: string; date: string; bankAccountId: string; rate: RateSnapshot; shares: RefundShare[] };
type PlannedLine = RefundLine & { baseMinor: number; fxMinor: number };

function readRefund(sqlite: Database.Database, side: PartySide, refundId: string): RefundRow {
  const t = sideSql[side];
  const row = sqlite.prepare(`
    SELECT id, refund_number AS number, ${t.partyColumn} AS party_id, date, bank_account_id, amount_minor, currency_code,
      exchange_rate_to_base, exchange_rate_date, exchange_rate_source, base_amount_minor, document_status
    FROM ${t.refundTable} WHERE id = ?
  `).get(refundId) as RefundRow | undefined;
  if (!row) throw new Error("Refund not found.");
  return row;
}

function readLines(sqlite: Database.Database, side: PartySide, refundId: string): RefundLine[] {
  const t = sideSql[side];
  return sqlite.prepare(`
    SELECT CASE WHEN l.${t.refundNoteColumn} IS NULL THEN 'payment' ELSE 'note' END AS kind,
      COALESCE(l.${t.refundNoteColumn}, l.${t.refundPaymentColumn}) AS sourceId, l.amount_minor AS amountMinor, l.released_carrying_amount_minor AS carryingMinor,
      COALESCE(n.${t.noteNumberColumn}, p.${t.paymentNumberColumn}) AS number
    FROM ${t.refundLineTable} l
    LEFT JOIN ${t.noteTable} n ON n.id = l.${t.refundNoteColumn}
    LEFT JOIN ${t.paymentTable} p ON p.id = l.${t.refundPaymentColumn}
    WHERE l.refund_id = ? ORDER BY l.position
  `).all(refundId) as RefundLine[];
}

const storedRate = (sqlite: Database.Database, row: RefundRow) => storedRateSnapshot(sqlite, {
  currencyCode: row.currency_code, exchangeRateToBase: row.exchange_rate_to_base, exchangeRateDate: row.exchange_rate_date, exchangeRateSource: row.exchange_rate_source,
});

const storedTerms = (sqlite: Database.Database, side: PartySide, row: RefundRow): RefundTerms => ({
  partyId: row.party_id, date: row.date, bankAccountId: row.bank_account_id, rate: storedRate(sqlite, row), shares: readLines(sqlite, side, row.id),
});

/** Who, in which currency and how much from which credits, as entered. `fixedRate`: the rate a posted refund keeps. */
function readTerms(sqlite: Database.Database, side: PartySide, data: RefundData, fixedRate?: RateSnapshot): RefundTerms {
  const [first] = data.lines;
  const credit = getCreditState(sqlite, side, first.sourceKind, first.sourceId);
  if (!credit) throw new Error("Only posted credit can be refunded.");
  const rate = fixedRate ?? resolveRateSnapshot(sqlite, {
    currencyCode: data.currencyCode || credit.currencyCode,
    exchangeRateToBase: data.exchangeRateToBase,
    exchangeRateDate: data.exchangeRateDate,
    exchangeRateSource: data.exchangeRateSource,
    relevantDate: data.date,
    enforceVatPolicy: false,
  });
  const shares = data.lines.map((line) => ({ kind: line.sourceKind, sourceId: line.sourceId, amountMinor: parseCurrencyAmountToMinor(line.amount, rate.currencyMinorUnit) }));
  const total = shares.reduce((sum, share) => sum + share.amountMinor, 0);
  if (data.amount !== undefined && parseCurrencyAmountToMinor(data.amount, rate.currencyMinorUnit) !== total) {
    throw new Error(`The amount must be the ${formatMinor(sqlite, total, rate.currencyCode)} taken from the credits below.`);
  }
  return { partyId: data.partyId || credit.partyId, date: data.date, bankAccountId: data.bankAccountId, rate, shares };
}

/** Checks the refund against the credits as they are now, and works out its amounts in the base currency. */
function planRefund(sqlite: Database.Database, side: PartySide, { partyId, date, bankAccountId, rate, shares }: RefundTerms) {
  const seen = new Set<string>();
  const toBase = (minor: number) => convertToBase(minor, rate.currencyMinorUnit, rate.baseMinorUnit, rate.exchangeRateToBase);
  const amountMinor = addMinor(shares.map((share) => share.amountMinor));
  const totalBaseMinor = toBase(amountMinor);
  let baseLeftMinor = totalBaseMinor;
  const lines = shares.map((share, index): PlannedLine => {
    const state = getCreditState(sqlite, side, share.kind, share.sourceId);
    if (!state || state.documentStatus !== "posted") throw new Error(state ? `${state.number} is not posted, so it has no credit to refund.` : "Only posted credit can be refunded.");
    if (state.partyId !== partyId) throw new Error(`${state.number} belongs to another ${side}.`);
    if (state.currencyCode !== rate.currencyCode) throw new Error(`${state.number} is in ${state.currencyCode}. Make a separate refund for each currency.`);
    if (seen.has(share.sourceId)) throw new Error(`${state.number} is listed twice.`);
    seen.add(share.sourceId);
    if (date < state.date) throw new Error(`The refund cannot be dated before ${state.number}.`);
    if (share.amountMinor <= 0) throw new Error("Refund amount must be greater than zero.");
    if (share.amountMinor > state.unallocatedMinor) {
      throw new Error(`Only ${formatMinor(sqlite, state.unallocatedMinor, state.currencyCode)} of ${state.number} is available to refund.`);
    }
    const baseMinor = index === shares.length - 1 ? baseLeftMinor : toBase(share.amountMinor);
    baseLeftMinor -= baseMinor;
    const carryingMinor = proportionalCarryingRelease(share.amountMinor, state.unallocatedMinor, state.unallocatedBaseMinor);
    // Money out for less than the credit was worth is a gain; money in for less is a loss.
    return { ...share, number: state.number, baseMinor, carryingMinor, fxMinor: side === "customer" ? carryingMinor - baseMinor : baseMinor - carryingMinor };
  });
  if (!sqlite.prepare("SELECT 1 FROM accounts WHERE id = ? AND is_active = 1 AND subtype IN ('bank', 'cash')").get(bankAccountId)) {
    throw new Error("Choose an active Bank or Cash account.");
  }
  // A foreign-currency bank account only moves its own currency; its line then carries the amount in it too.
  const bank = assertBankAcceptsCurrency(sqlite, bankAccountId, rate.currencyCode, "refund");
  const sum = (key: "carryingMinor" | "fxMinor") => addMinor(lines.map((line) => line[key]));
  return {
    lines, amountMinor, baseMinor: totalBaseMinor, carryingMinor: sum("carryingMinor"), fxMinor: sum("fxMinor"),
    bankCurrencyMinor: bank.isBase ? null : side === "customer" ? -amountMinor : amountMinor,
  };
}

type RefundPlan = ReturnType<typeof planRefund>;

function insertLines(sqlite: Database.Database, side: PartySide, refundId: string, lines: readonly PlannedLine[]) {
  const t = sideSql[side];
  const insert = sqlite.prepare(`
    INSERT INTO ${t.refundLineTable} (id, refund_id, ${t.refundNoteColumn}, ${t.refundPaymentColumn}, amount_minor, released_carrying_amount_minor, realized_fx_amount_minor, position)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  lines.forEach((line, index) => insert.run(
    randomUUID(), refundId, line.kind === "note" ? line.sourceId : null, line.kind === "payment" ? line.sourceId : null,
    line.amountMinor, line.carryingMinor, line.fxMinor, index + 1,
  ));
}

/** Writes what the refund is now: its header and, in place of the old ones, its lines. */
function storeRefund(sqlite: Database.Database, side: PartySide, refundId: string, terms: RefundTerms, plan: RefundPlan) {
  const t = sideSql[side];
  sqlite.prepare(`
    UPDATE ${t.refundTable} SET ${t.partyColumn} = ?, date = ?, bank_account_id = ?, amount_minor = ?,
      currency_code = ?, exchange_rate_to_base = ?, exchange_rate_date = ?, exchange_rate_source = ?,
      base_amount_minor = ?, released_carrying_amount_minor = ?, realized_fx_amount_minor = ?
    WHERE id = ?
  `).run(
    terms.partyId, terms.date, terms.bankAccountId, plan.amountMinor,
    terms.rate.currencyCode, terms.rate.exchangeRateToBase, terms.rate.exchangeRateDate, terms.rate.exchangeRateSource,
    plan.baseMinor, plan.carryingMinor, plan.fxMinor, refundId,
  );
  sqlite.prepare(`DELETE FROM ${t.refundLineTable} WHERE refund_id = ?`).run(refundId);
  insertLines(sqlite, side, refundId, plan.lines);
}

function postRefund(sqlite: Database.Database, side: PartySide, refund: { id: string; number: string }, terms: RefundTerms, plan: RefundPlan) {
  const settings = sqlite.prepare(`
    SELECT ${side === "customer" ? "accounts_receivable_account_id" : "accounts_payable_account_id"} AS control,
      realized_fx_gain_account_id AS gain, realized_fx_loss_account_id AS loss
    FROM business_accounting_settings WHERE id = 'default'
  `).get() as { control: string | null; gain: string | null; loss: string | null } | undefined;
  if (!settings?.control) throw new Error(`${side === "customer" ? "Accounts receivable" : "Accounts payable"} account is not configured.`);
  const { control, gain, loss } = settings;
  if (plan.lines.some((line) => line.fxMinor !== 0) && (!gain || !loss)) {
    throw new Error("Choose the exchange gain and loss accounts in Settings → Currencies first.");
  }
  const { label, type } = REFUND[side];
  const { number: reference } = refund;
  const title = `${label} ${reference}`;
  const description = plan.lines.length === 1 ? `${title} for ${plan.lines[0].number}` : title;
  const party = side === "customer" ? { customerId: terms.partyId } : { supplierId: terms.partyId };
  const out = side === "customer";
  const controlLines = plan.lines.filter((line) => line.carryingMinor > 0).map((line): JournalLineInput => ({
    accountId: control, description: `${title} for ${line.number}`, [out ? "debitMinor" : "creditMinor"]: line.carryingMinor, ...party, reference,
  }));
  const bankLine: JournalLineInput = {
    accountId: terms.bankAccountId, description, [out ? "creditMinor" : "debitMinor"]: plan.baseMinor, reference, currencyAmountMinor: plan.bankCurrencyMinor,
  };
  const fxLines = plan.lines.filter((line) => line.fxMinor !== 0).map((line): JournalLineInput => {
    const on = plan.lines.length === 1 ? reference : `${reference} for ${line.number}`;
    return line.fxMinor > 0
      ? { accountId: gain!, description: `Realized FX gain on ${on}`, creditMinor: line.fxMinor, reference }
      : { accountId: loss!, description: `Realized FX loss on ${on}`, debitMinor: -line.fxMinor, reference };
  });
  postTransaction(sqlite, {
    sourceType: type, sourceId: refund.id, date: terms.date, description,
    lines: [...(out ? [...controlLines, bankLine] : [bankLine, ...controlLines]), ...fxLines],
  });
}

/** Posts a draft or an approved refund, at the credits' values now. */
function postStored(sqlite: Database.Database, side: PartySide, row: RefundRow) {
  assertDateNotLocked(sqlite, row.date, REFUND[side].label);
  const terms = storedTerms(sqlite, side, row);
  const plan = planRefund(sqlite, side, terms);
  storeRefund(sqlite, side, row.id, terms, plan);
  sqlite.prepare(`UPDATE ${sideSql[side].refundTable} SET document_status = 'posted', posted_at = ? WHERE id = ?`).run(new Date().toISOString(), row.id);
  postRefund(sqlite, side, row, terms, plan);
}

/** Changes whenever the refund or what it pays back does; an edit form sends back the one it was opened with. */
export function refundVersion(sqlite: Database.Database, side: PartySide, refundId: string) {
  const row = sqlite.prepare(`SELECT * FROM ${sideSql[side].refundTable} WHERE id = ?`).get(refundId);
  return createHash("sha256").update(JSON.stringify([row, readLines(sqlite, side, refundId)])).digest("hex").slice(0, 32);
}

const resultOf = (row: RefundRow, documentStatus: string = row.document_status) => ({
  id: row.id, paymentNumber: row.number, partyId: row.party_id, amountMinor: row.amount_minor,
  baseAmountMinor: row.base_amount_minor, currencyCode: row.currency_code, documentStatus,
});

function refundEngine(side: PartySide): SettlementEngine<RefundLine> {
  const t = sideSql[side];
  const { type, label, numberKind } = REFUND[side];
  /** Notes that got credit back put it on the invoice they were issued against, when that is open. */
  const reapply = (sqlite: Database.Database, lines: readonly RefundLine[]) => reapplySourceNotes(
    sqlite, side === "customer" ? receiptConfig : supplierPaymentConfig,
    sourceDocumentsOf(sqlite, side, lines.filter((line) => line.kind === "note").map((line) => line.sourceId)),
  );
  const reconciled = `This refund is in a completed bank reconciliation, so its ${side}, date, account and amounts can't be changed.`;
  return {
    side,
    table: t.refundTable,
    numberColumn: "refund_number",
    partyColumn: t.partyColumn,

    create(sqlite, data: RefundData, userId, { resolveStatus, capBusinessId }) {
      assertDateNotLocked(sqlite, data.date, label);
      const terms = readTerms(sqlite, side, data);
      const plan = planRefund(sqlite, side, terms);
      const status = resolveStatus(plan.baseMinor);
      const id = randomUUID();
      const now = new Date().toISOString();
      assertDocumentCapacity(capBusinessId, sqlite, t.refundTable);
      const number = allocateNumber(sqlite, numberKind);
      sqlite.prepare(`
        INSERT INTO ${t.refundTable} (
          id, refund_number, ${t.partyColumn}, date, bank_account_id, amount_minor,
          currency_code, exchange_rate_to_base, exchange_rate_date, exchange_rate_source,
          base_amount_minor, released_carrying_amount_minor, realized_fx_amount_minor,
          reference, description, document_status, created_by, created_at, posted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, number, terms.partyId, terms.date, terms.bankAccountId, plan.amountMinor,
        terms.rate.currencyCode, terms.rate.exchangeRateToBase, terms.rate.exchangeRateDate, terms.rate.exchangeRateSource,
        plan.baseMinor, plan.carryingMinor, plan.fxMinor,
        data.reference || null, data.description || null, status, userId, now, status === "posted" ? now : null,
      );
      recordDocumentTemplateInTransaction(sqlite, `${side}-refund`, id);
      insertLines(sqlite, side, id, plan.lines);
      if (status === "posted") postRefund(sqlite, side, { id, number }, terms, plan);
      return resultOf(readRefund(sqlite, side, id));
    },

    /** The same rules as editing a receipt or payment (settlement-service.ts, `updateSettlement`). */
    update(sqlite, id, data: RefundData, { assertMayChangePosted }) {
      const current = readRefund(sqlite, side, id);
      if (current.document_status === "void") throw new Error("A void refund cannot be edited.");
      if (current.document_status === "pending_approval") throw new Error("This refund is waiting for approval. Withdraw or reject it to draft before editing.");
      if (data.version && data.version !== refundVersion(sqlite, side, id)) throw new Error("This refund was changed after you opened it. Reload the page and try again.");
      const posted = current.document_status === "posted";
      if (posted) assertDateNotLocked(sqlite, current.date, label);
      assertDateNotLocked(sqlite, data.date, label);
      const kept = posted ? storedRate(sqlite, current) : undefined;
      if (kept && ((data.currencyCode && data.currencyCode !== kept.currencyCode)
        || (kept.exchangeRateSource !== "Base" && data.exchangeRateToBase && Number(data.exchangeRateToBase) !== Number(kept.exchangeRateToBase)))) {
        throw new Error("The currency and exchange rate of a posted refund can't be changed. Void it and record it again.");
      }
      const terms = readTerms(sqlite, side, data, kept);
      const before = readLines(sqlite, side, id);
      const amountMinor = terms.shares.reduce((sum, share) => sum + share.amountMinor, 0);

      const partyChanged = terms.partyId !== current.party_id;
      const bankChanged = terms.bankAccountId !== current.bank_account_id || amountMinor !== current.amount_minor || terms.rate.currencyCode !== current.currency_code;
      const moneyChanged = partyChanged || bankChanged || terms.date !== current.date || Number(terms.rate.exchangeRateToBase) !== Number(current.exchange_rate_to_base);
      const linesChanged = terms.shares.length !== before.length
        || before.some((line) => !terms.shares.some((share) => share.sourceId === line.sourceId && share.amountMinor === line.amountMinor));

      sqlite.prepare(`UPDATE ${t.refundTable} SET reference = ?, description = ? WHERE id = ?`).run(data.reference || null, data.description || null, id);
      const result = {
        id, paymentNumber: current.number, partyId: terms.partyId, documentStatus: current.document_status,
        currencyCode: terms.rate.currencyCode, amountMinor, before: current,
      };
      if (!moneyChanged && !linesChanged) return { updated: { ...result, changed: false, amendment: null, settled: null }, reapplied: [] };

      if (posted && bankChanged) releaseStatementMatchesForSource(sqlite, type, id, reconciled);
      // Moved past the statement line it is matched to, it would keep that statement from ever agreeing with the books.
      else if (posted && data.date > current.date) releaseStatementMatchesForSource(sqlite, type, id, reconciled, { datedBefore: data.date });
      else if (posted) assertSourceNotReconciled(sqlite, type, id, reconciled);

      // Its own lines no longer count against the credits when the new ones are checked.
      sqlite.prepare(`DELETE FROM ${t.refundLineTable} WHERE refund_id = ?`).run(id);
      const plan = planRefund(sqlite, side, terms);
      if (posted && moneyChanged) assertMayChangePosted(Math.max(plan.baseMinor, current.base_amount_minor));
      const amendment = posted
        ? supersedePosting(sqlite, { sourceType: type, documentId: id, documentLabel: label.toLowerCase(), documentNumber: current.number, taxDate: current.date })
        : null;
      storeRefund(sqlite, side, id, terms, plan);
      if (posted) postRefund(sqlite, side, current, terms, plan);
      const after = readLines(sqlite, side, id);
      const reduced = posted ? before.filter((line) => (after.find((now) => now.sourceId === line.sourceId)?.amountMinor ?? 0) < line.amountMinor) : [];
      return { updated: { ...result, changed: true, amendment, settled: linesChanged ? { before, after } : null }, reapplied: reapply(sqlite, reduced) };
    },

    postPending(sqlite, id) {
      const row = readRefund(sqlite, side, id);
      if (row.document_status === "posted") return;
      if (row.document_status === "void") throw new Error("A void refund cannot be posted.");
      postStored(sqlite, side, row);
    },

    revertToDraft(sqlite, id) {
      if (readRefund(sqlite, side, id).document_status !== "pending_approval") throw new Error("Only a refund waiting for approval can go back to draft.");
      sqlite.prepare(`UPDATE ${t.refundTable} SET document_status = 'draft' WHERE id = ?`).run(id);
    },

    submitOrPostDraft(sqlite, id, resolveStatus) {
      const row = readRefund(sqlite, side, id);
      if (row.document_status !== "draft") throw new Error("Only a draft refund can be submitted or posted.");
      const status = resolveStatus(row.base_amount_minor);
      if (status === "posted") {
        postStored(sqlite, side, row);
      } else {
        assertDateNotLocked(sqlite, row.date, label);
        planRefund(sqlite, side, storedTerms(sqlite, side, row));
        sqlite.prepare(`UPDATE ${t.refundTable} SET document_status = 'pending_approval' WHERE id = ?`).run(id);
      }
      return resultOf(row, status);
    },

    deleteDraft(sqlite, id) {
      const row = readRefund(sqlite, side, id);
      if (row.document_status !== "draft") throw new Error("Only a draft refund can be deleted.");
      // The lines go with it (ON DELETE CASCADE).
      sqlite.prepare(`DELETE FROM ${t.refundTable} WHERE id = ? AND document_status = 'draft'`).run(id);
      return { id, paymentNumber: row.number, partyId: row.party_id };
    },

    void(sqlite, id) {
      const row = readRefund(sqlite, side, id);
      if (row.document_status !== "posted") throw new Error("Only a posted refund can be voided.");
      const today = getBusinessTodayIso();
      assertDateNotLocked(sqlite, row.date, "Refund void");
      assertDateNotLocked(sqlite, today, "Refund void");
      releaseStatementMatchesForSource(sqlite, type, id, "Cannot void a refund included in a completed bank reconciliation.");
      reverseTransaction(sqlite, {
        originalSourceType: type, originalSourceId: id, reversalSourceType: `${type}_void`, reversalSourceId: id,
        date: today, description: `Void refund ${row.number}`,
      });
      sqlite.prepare(`UPDATE ${t.refundTable} SET document_status = 'void', voided_at = ? WHERE id = ?`).run(new Date().toISOString(), id);
      return { reapplied: reapply(sqlite, readLines(sqlite, side, id)) };
    },
  };
}

/** Refunds on the shared settlement commands: sales or purchases permissions, approval, activity. */
const definition = (side: PartySide): SettlementDocumentDefinition<RefundInput, RefundLine> => ({
  engine: refundEngine(side),
  module: sideSql[side].module,
  entityType: REFUND[side].type,
  partyKey: side === "customer" ? "customerId" : "supplierId",
  recordNoun: REFUND[side].label.toLowerCase(),
  draftNoun: REFUND[side].label.toLowerCase(),
  fallbackNumber: "Refund",
  settledVerb: "pays back",
  parseInput: (input) => refundInputSchema.parse(input),
});
const refundDocument = { customer: definition("customer"), supplier: definition("supplier") };

/** What a refund did, in the history of each receipt, payment or note it takes from. */
function logOnCredits(businessId: string, userId: string, side: PartySide, refund: { id: string; number: string; currencyCode: string }, lines: readonly RefundLine[], action: string, summary: (line: RefundLine, amount: string) => string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  for (const line of lines) {
    recordActivity(businessId, {
      userId, action, entityType: sourceSql(side, line.kind).entityType, entityId: line.sourceId, entityNumber: line.number,
      summary: summary(line, formatMinor(sqlite, line.amountMinor, refund.currencyCode)),
      details: { refundId: refund.id, refundNumber: refund.number, amountMinor: line.amountMinor, currency: refund.currencyCode },
      sqlite,
    });
  }
}

function logPosted(businessId: string, userId: string, side: PartySide, refundId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const { number, currency_code: currencyCode } = readRefund(sqlite, side, refundId);
  logOnCredits(businessId, userId, side, { id: refundId, number, currencyCode }, readLines(sqlite, side, refundId), "posted", (line, amount) =>
    side === "customer" ? `Refunded ${amount} to customer from ${line.number} (${number})` : `Received refund of ${amount} from supplier from ${line.number} (${number})`);
}

export function createRefund(businessId: string, userId: string, side: PartySide, input: RefundInput) {
  assertMutationPermission(businessId, userId, sideSql[side].module, "create");
  const result = createSettlementDocument(businessId, userId, refundDocument[side], input);
  if (result.documentStatus === "posted") logPosted(businessId, userId, side, result.id);
  return { id: result.id, refundNumber: result.paymentNumber, documentStatus: result.documentStatus };
}

/** A refund of one credit, from the Refund button on its page. */
export function createCustomerRefund(businessId: string, userId: string, input: PartyRefundInput) {
  assertMutationPermission(businessId, userId, "sales", "create");
  return createRefund(businessId, userId, "customer", partyRefundInputSchema.parse(input));
}

export function createSupplierRefund(businessId: string, userId: string, input: PartyRefundInput) {
  assertMutationPermission(businessId, userId, "purchases", "create");
  return createRefund(businessId, userId, "supplier", partyRefundInputSchema.parse(input));
}

export function updateRefund(businessId: string, userId: string, side: PartySide, refundId: string, input: RefundInput) {
  assertMutationPermission(businessId, userId, sideSql[side].module, "edit");
  const updated = updateSettlementDocument(businessId, userId, refundDocument[side], refundId, input);
  if (updated.documentStatus === "posted" && updated.settled) {
    const refund = { id: refundId, number: updated.paymentNumber, currencyCode: updated.currencyCode };
    const { before, after } = updated.settled;
    logOnCredits(businessId, userId, side, refund, after.filter((line) => !before.some((old) => old.sourceId === line.sourceId && old.amountMinor === line.amountMinor)),
      "updated", (line, amount) => `Refund ${refund.number} was changed: it pays back ${amount} of ${line.number}`);
    logOnCredits(businessId, userId, side, refund, before.filter((line) => !after.some((now) => now.sourceId === line.sourceId)),
      "updated", (line) => `Refund ${refund.number} was changed: it no longer pays back ${line.number}`);
  }
  return updated;
}

export function submitOrPostDraftRefund(businessId: string, userId: string, side: PartySide, refundId: string, intent: "post" | "submit_approval" = "post") {
  assertMutationPermission(businessId, userId, sideSql[side].module, "edit");
  const result = submitOrPostDraftSettlementDocument(businessId, userId, refundDocument[side], refundId, intent);
  if (result.documentStatus === "posted") logPosted(businessId, userId, side, refundId);
  return result;
}

/** An approver's decision: posts the refund (approval-service.ts). */
export function postPendingRefund(businessId: string, userId: string, side: PartySide, refundId: string) {
  assertMutationPermission(businessId, userId, sideSql[side].module, "post");
  postPendingSettlementDocument(businessId, userId, refundDocument[side], refundId);
  logPosted(businessId, userId, side, refundId);
}

export function revertRefundToDraft(businessId: string, userId: string, side: PartySide, refundId: string) {
  assertMutationPermission(businessId, userId, sideSql[side].module, "post");
  revertSettlementDocumentToDraft(businessId, userId, refundDocument[side], refundId);
}

export function deleteDraftRefund(businessId: string, userId: string, side: PartySide, refundId: string) {
  assertMutationPermission(businessId, userId, sideSql[side].module, "delete");
  deleteDraftSettlementDocument(businessId, userId, refundDocument[side], refundId);
}

export function voidRefund(businessId: string, userId: string, side: PartySide, refundId: string) {
  assertMutationPermission(businessId, userId, sideSql[side].module, "delete");
  voidSettlementDocument(businessId, userId, refundDocument[side], refundId);
  const { sqlite } = getBusinessDb(businessId, userId);
  const { number, currency_code: currencyCode } = readRefund(sqlite, side, refundId);
  logOnCredits(businessId, userId, side, { id: refundId, number, currencyCode }, readLines(sqlite, side, refundId), "voided",
    (line, amount) => `Voided refund ${number} (${amount}) on ${line.number}`);
}

export function voidCustomerRefund(businessId: string, userId: string, refundId: string) {
  assertMutationPermission(businessId, userId, "sales", "delete");
  voidRefund(businessId, userId, "customer", refundId);
}

export function voidSupplierRefund(businessId: string, userId: string, refundId: string) {
  assertMutationPermission(businessId, userId, "purchases", "delete");
  voidRefund(businessId, userId, "supplier", refundId);
}

export type PartyRefundRow = {
  id: string; number: string; date: string; reference: string | null; status: string; amountMinor: number; currencyCode: string; minorUnit: number;
  /** The numbers of what it pays back. */
  credits: string;
};

/** A customer's or supplier's refunds, newest first, for their page. */
export function listRefundsForParty(businessId: string, userId: string, side: PartySide, partyId: string): PartyRefundRow[] {
  const { sqlite } = getBusinessDb(businessId, userId);
  const t = sideSql[side];
  return sqlite.prepare(`
    SELECT r.id, r.refund_number AS number, r.date, r.reference, r.document_status AS status, r.amount_minor AS amountMinor,
      r.currency_code AS currencyCode, c.minor_unit AS minorUnit,
      (SELECT GROUP_CONCAT(COALESCE(n.${t.noteNumberColumn}, p.${t.paymentNumberColumn}), ', ') FROM ${t.refundLineTable} l
        LEFT JOIN ${t.noteTable} n ON n.id = l.${t.refundNoteColumn} LEFT JOIN ${t.paymentTable} p ON p.id = l.${t.refundPaymentColumn}
        WHERE l.refund_id = r.id) AS credits
    FROM ${t.refundTable} r INNER JOIN currencies c ON c.code = r.currency_code
    WHERE r.${t.partyColumn} = ? ORDER BY r.date DESC, r.created_at DESC, r.rowid DESC
  `).all(partyId) as PartyRefundRow[];
}

export type RefundRecord = NonNullable<ReturnType<typeof getRefund>>;

/** A refund with what it pays back, its journals and its earlier postings, for its page. */
export function getRefund(businessId: string, userId: string, side: PartySide, refundId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const t = sideSql[side];
  const { type, partyTable } = REFUND[side];
  const refund = sqlite.prepare(`
    SELECT r.*, r.${t.partyColumn} AS party_id, p.name AS party_name, p.email AS party_email,
      COALESCE((SELECT ba.name FROM bank_accounts ba WHERE ba.ledger_account_id = a.id AND ba.is_active = 1 ORDER BY ba.name LIMIT 1), a.name) AS bank_account_name
    FROM ${t.refundTable} r
    INNER JOIN ${partyTable} p ON p.id = r.${t.partyColumn}
    INNER JOIN accounts a ON a.id = r.bank_account_id
    WHERE r.id = ?
  `).get(refundId) as (Omit<RefundRow, "number"> & {
    refund_number: string; party_name: string; party_email: string | null; bank_account_name: string;
    released_carrying_amount_minor: number; realized_fx_amount_minor: number; reference: string | null; description: string | null;
    created_by: string; created_at: string; posted_at: string | null; voided_at: string | null;
  }) | undefined;
  if (!refund) return null;
  const journals = sqlite.prepare(`
    SELECT id, entry_number, source_type, date FROM journal_entries
    WHERE source_id = ? AND source_type IN (?, ?) ORDER BY CASE source_type WHEN ? THEN 0 ELSE 1 END
  `).all(refundId, type, `${type}_void`, type) as { id: string; entry_number: string; source_type: string; date: string }[];
  return { refund, lines: readLines(sqlite, side, refundId), journals, amendmentJournals: listAmendmentHistory(sqlite, type, refundId) };
}

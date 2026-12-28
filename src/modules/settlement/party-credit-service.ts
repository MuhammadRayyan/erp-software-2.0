import { randomUUID } from "node:crypto";
import { REFUND_LINES } from "./refund-sql";
import { assertDocumentCapacity } from "@/core/permissions/document-caps";
import type Database from "better-sqlite3";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso, minorToDecimalString } from "@/core/format";
import { assertDateNotLocked } from "@/modules/accounting/services/financial-lock-service";
import { postTransaction, reverseTransaction, type JournalLineInput } from "@/modules/accounting/services/posting-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { convertToBase, parseCurrencyAmountToMinor, proportionalCarryingRelease } from "@/modules/currency/conversion";
import { getCurrency } from "@/modules/currency/currency";
import { resolveRateSnapshot } from "@/modules/currency/validation";
import { assertBankAcceptsCurrency } from "@/modules/banking/bank-currency";
import { receiptConfig } from "@/modules/receipts/receipt-service";
import { supplierPaymentConfig } from "@/modules/supplier-payments/supplier-payment-service";
import { applySettlementCredit, creditAllocationFxLines, getOpenState, postCreditAllocationFx } from "./settlement-service";
import {
  applyNoteCreditInputSchema,
  applyPartyCreditInputSchema,
  partyRefundInputSchema,
  type ApplyNoteCreditInput,
  type ApplyPartyCreditInput,
  type PartyRefundInput,
} from "./party-credit-input";

/**
 * Party credit: money a customer or supplier has with us that is not yet used.
 *
 * It sits on its source document and is never stored as a separate balance:
 *   - a receipt / supplier payment larger than what it settled (an overpayment
 *     or an advance): credit = amount − allocations − refunds;
 *   - a credit note / debit note larger than what was still open on its source
 *     invoice: credit = total − allocations − refunds.
 * The posting of the source document already moved the whole amount through
 * Accounts Receivable / Payable, so the party's ledger balance includes it.
 * Credit can be applied to another open document of the same party and
 * currency, refunded through a bank/cash account, and an application can be
 * removed again.
 *
 * Base amounts: a source's base value is what it moved in the control account.
 * Allocations record how much of that base they consumed
 * (`settlement_base_amount`) and how much document carrying value they released
 * (`base_carrying_amount_released`); the difference is realized FX and is
 * booked so the control account keeps tying out to the subledger.
 */

export type PartySide = "customer" | "supplier";
export type CreditSourceKind = "payment" | "note";

const sideSql = {
  customer: {
    noteTable: "sales_credit_notes",
    noteNumberColumn: "credit_note_number",
    noteDateColumn: "date",
    noteAllocationTable: "sales_credit_note_allocations",
    noteAllocationColumn: "credit_note_id",
    noteAllocationBaseExpr: "COALESCE(a.settlement_base_amount, a.base_carrying_amount_released)",
    noteSourceColumn: "source_invoice_id",
    noteFxSourceType: "sales_credit_note_allocation",
    noteEntityType: "sales_credit_note",
    paymentTable: "receipts",
    paymentNumberColumn: "receipt_number",
    paymentAllocationTable: "receipt_allocations",
    paymentAllocationColumn: "receipt_id",
    paymentFxSourceType: "receipt_credit_allocation",
    paymentRemovalSourceType: "receipt_allocation_removal",
    paymentEntityType: "receipt",
    partyColumn: "customer_id",
    allocationDocumentColumn: "sales_invoice_id",
    refundTable: "customer_refunds" as const,
    refundLineTable: "customer_refund_lines",
    refundNoteColumn: "credit_note_id",
    refundPaymentColumn: "receipt_id",
    documentTable: "sales_invoices",
    documentNumberColumn: "invoice_number",
    module: "sales" as const,
  },
  supplier: {
    noteTable: "debit_notes",
    noteNumberColumn: "debit_note_number",
    noteDateColumn: "debit_note_date",
    noteAllocationTable: "debit_note_allocations",
    noteAllocationColumn: "debit_note_id",
    noteAllocationBaseExpr: "a.settlement_base_amount",
    noteSourceColumn: "purchase_invoice_id",
    noteFxSourceType: "debit_note_allocation",
    noteEntityType: "debit_note",
    paymentTable: "supplier_payments",
    paymentNumberColumn: "payment_number",
    paymentAllocationTable: "supplier_payment_allocations",
    paymentAllocationColumn: "payment_id",
    paymentFxSourceType: "supplier_payment_credit_allocation",
    paymentRemovalSourceType: "supplier_payment_allocation_removal",
    paymentEntityType: "supplier_payment",
    partyColumn: "supplier_id",
    allocationDocumentColumn: "purchase_invoice_id",
    refundTable: "supplier_refunds" as const,
    refundLineTable: "supplier_refund_lines",
    refundNoteColumn: "debit_note_id",
    refundPaymentColumn: "supplier_payment_id",
    documentTable: "purchase_invoices",
    documentNumberColumn: "internal_number",
    module: "purchases" as const,
  },
};

/** SQL names for one source kind on one side. */
function sourceSql(side: PartySide, kind: CreditSourceKind) {
  const t = sideSql[side];
  return kind === "note"
    ? {
        table: t.noteTable,
        numberColumn: t.noteNumberColumn,
        dateColumn: t.noteDateColumn,
        totalColumn: "total_minor",
        baseTotalColumn: "base_total_minor",
        allocationTable: t.noteAllocationTable,
        allocationColumn: t.noteAllocationColumn,
        allocationForeignExpr: "a.amount_minor",
        allocationBaseExpr: t.noteAllocationBaseExpr,
        refundColumn: t.refundNoteColumn,
        fxSourceType: t.noteFxSourceType,
        entityType: t.noteEntityType,
      }
    : {
        table: t.paymentTable,
        numberColumn: t.paymentNumberColumn,
        dateColumn: "date",
        totalColumn: "amount_minor",
        baseTotalColumn: "base_amount_minor",
        allocationTable: t.paymentAllocationTable,
        allocationColumn: t.paymentAllocationColumn,
        allocationForeignExpr: "COALESCE(a.foreign_amount_allocated, a.amount_minor)",
        allocationBaseExpr: "COALESCE(a.settlement_base_amount, a.base_carrying_amount_released, a.amount_minor)",
        refundColumn: t.refundPaymentColumn,
        fxSourceType: t.paymentFxSourceType,
        entityType: t.paymentEntityType,
      };
}

type CreditRow = {
  id: string;
  number: string;
  party_id: string;
  date: string;
  document_status: string;
  currency_code: string;
  total_minor: number;
  base_total_minor: number;
  allocated_minor: number;
  allocated_base_minor: number;
  refunded_minor: number;
  refunded_base_minor: number;
};

export type CreditState = {
  kind: CreditSourceKind;
  sourceId: string;
  number: string;
  partyId: string;
  date: string;
  currencyCode: string;
  documentStatus: string;
  totalMinor: number;
  baseTotalMinor: number;
  allocatedMinor: number;
  refundedMinor: number;
  unallocatedMinor: number;
  unallocatedBaseMinor: number;
};

/** A note's credit state; `noteId` is kept for existing callers. */
export type NoteCreditState = CreditState & { noteId: string };

function creditRows(sqlite: Database.Database, side: PartySide, kind: CreditSourceKind, where: string, params: unknown[]) {
  const s = sourceSql(side, kind);
  const t = sideSql[side];
  return sqlite.prepare(`
    SELECT n.id, n.${s.numberColumn} AS number, n.${t.partyColumn} AS party_id, n.${s.dateColumn} AS date,
      n.document_status, n.currency_code, n.${s.totalColumn} AS total_minor, n.${s.baseTotalColumn} AS base_total_minor,
      COALESCE((SELECT SUM(${s.allocationForeignExpr}) FROM ${s.allocationTable} a WHERE a.${s.allocationColumn} = n.id), 0) AS allocated_minor,
      COALESCE((SELECT SUM(${s.allocationBaseExpr}) FROM ${s.allocationTable} a WHERE a.${s.allocationColumn} = n.id), 0) AS allocated_base_minor,
      COALESCE((SELECT SUM(r.amount_minor) FROM ${REFUND_LINES[side]} r WHERE r.${s.refundColumn} = n.id AND r.document_status = 'posted'), 0) AS refunded_minor,
      COALESCE((SELECT SUM(r.released_carrying_amount_minor) FROM ${REFUND_LINES[side]} r WHERE r.${s.refundColumn} = n.id AND r.document_status = 'posted'), 0) AS refunded_base_minor
    FROM ${s.table} n
    WHERE ${where}
    ORDER BY n.${s.dateColumn}, n.created_at
  `).all(...params) as CreditRow[];
}

function toState(kind: CreditSourceKind, row: CreditRow): CreditState {
  return {
    kind,
    sourceId: row.id,
    number: row.number,
    partyId: row.party_id,
    date: row.date,
    currencyCode: row.currency_code,
    documentStatus: row.document_status,
    totalMinor: row.total_minor,
    baseTotalMinor: row.base_total_minor,
    allocatedMinor: row.allocated_minor,
    refundedMinor: row.refunded_minor,
    unallocatedMinor: Math.max(0, row.total_minor - row.allocated_minor - row.refunded_minor),
    unallocatedBaseMinor: Math.max(0, row.base_total_minor - row.allocated_base_minor - row.refunded_base_minor),
  };
}

export function getCreditState(sqlite: Database.Database, side: PartySide, kind: CreditSourceKind, sourceId: string): CreditState | null {
  const row = creditRows(sqlite, side, kind, "n.id = ?", [sourceId])[0];
  return row ? toState(kind, row) : null;
}

/** Posted receipts/payments and notes of a party that still carry unallocated credit, oldest first. */
export function listPartyCredits(
  businessId: string,
  userId: string,
  side: PartySide,
  partyId: string,
  options: { applicableToDocumentId?: string } = {},
): CreditState[] {
  const { sqlite } = getBusinessDb(businessId, userId);
  const t = sideSql[side];
  const where = `n.${t.partyColumn} = ? AND n.document_status = 'posted'`;
  const documentId = options.applicableToDocumentId;
  return [
    ...creditRows(sqlite, side, "payment", where, [partyId]).map((row) => toState("payment", row)),
    ...creditRows(sqlite, side, "note", where, [partyId]).map((row) => toState("note", row)),
  ]
    .filter((state) => state.unallocatedMinor > 0)
    // A source already allocated to the document cannot take a second allocation on it.
    .filter((state) => !documentId || !documentsAppliedBy(sqlite, side, state.kind, state.sourceId).has(documentId))
    .sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number));
}

/** Posted notes of a party that still carry unallocated credit. */
export function listPartyNoteCredits(businessId: string, userId: string, side: PartySide, partyId: string): NoteCreditState[] {
  return listPartyCredits(businessId, userId, side, partyId)
    .filter((state) => state.kind === "note")
    .map((state) => ({ ...state, noteId: state.sourceId }));
}

/**
 * Whether a posted note's credit has been used beyond its source document (applied
 * elsewhere or refunded). Such a note cannot be edited or voided until those are undone.
 */
export function noteCreditInUse(sqlite: Database.Database, side: PartySide, noteId: string, sourceDocumentId: string | null) {
  const t = sideSql[side];
  const applied = sqlite.prepare(`
    SELECT 1 FROM ${t.noteAllocationTable} WHERE ${t.noteAllocationColumn} = ? AND (? IS NULL OR ${t.allocationDocumentColumn} <> ?) LIMIT 1
  `).get(noteId, sourceDocumentId, sourceDocumentId);
  const refunded = sqlite.prepare(`
    SELECT 1 FROM ${REFUND_LINES[side]} WHERE ${t.refundNoteColumn} = ? AND document_status = 'posted' LIMIT 1
  `).get(noteId);
  return Boolean(applied || refunded);
}

function nextRefundNumber(sqlite: Database.Database, table: "customer_refunds" | "supplier_refunds", prefix: string) {
  const row = sqlite.prepare(`
    SELECT MAX(CAST(substr(refund_number, ?) AS INTEGER)) AS last FROM ${table} WHERE substr(refund_number, 1, ?) = ?
  `).get(prefix.length + 1, prefix.length, prefix) as { last: number | null };
  return `${prefix}${String((row.last ?? 0) + 1).padStart(4, "0")}`;
}

function accountingSettings(sqlite: Database.Database) {
  const settings = sqlite.prepare(`
    SELECT accounts_receivable_account_id, accounts_payable_account_id,
      realized_fx_gain_account_id, realized_fx_loss_account_id
    FROM business_accounting_settings WHERE id = 'default'
  `).get() as {
    accounts_receivable_account_id: string | null;
    accounts_payable_account_id: string | null;
    realized_fx_gain_account_id: string | null;
    realized_fx_loss_account_id: string | null;
  } | undefined;
  if (!settings) throw new Error("Accounting settings are not configured.");
  return settings;
}

function formatMinor(sqlite: Database.Database, amountMinor: number, currencyCode: string) {
  const minorUnit = getCurrency(sqlite, currencyCode).minor_unit;
  return `${currencyCode} ${minorToDecimalString(amountMinor, currencyCode, minorUnit)}`;
}

/** Applies a note's unallocated credit to another open document of the same party. */
function applyNoteCredit(businessId: string, userId: string, side: PartySide, input: ApplyNoteCreditInput) {
  const t = sideSql[side];
  assertMutationPermission(businessId, userId, t.module, "post");
  const data = applyNoteCreditInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const config = side === "customer" ? receiptConfig : supplierPaymentConfig;
  const applied = sqlite.transaction(() => {
    const state = getCreditState(sqlite, side, "note", data.noteId);
    if (!state || state.documentStatus !== "posted") throw new Error("Only a posted note's credit can be applied.");
    const currency = getCurrency(sqlite, state.currencyCode);
    const amountMinor = parseCurrencyAmountToMinor(data.amount, currency.minor_unit);
    if (amountMinor <= 0) throw new Error("Amount must be greater than zero.");
    if (amountMinor > state.unallocatedMinor) {
      throw new Error(`Only ${formatMinor(sqlite, state.unallocatedMinor, state.currencyCode)} of ${state.number} is still unallocated.`);
    }
    const document = sqlite.prepare(`
      SELECT id, ${t.documentNumberColumn} AS number, ${t.partyColumn} AS party_id, currency_code, invoice_date, document_status
      FROM ${t.documentTable} WHERE id = ?
    `).get(data.documentId) as { id: string; number: string; party_id: string; currency_code: string; invoice_date: string; document_status: string } | undefined;
    if (!document || document.document_status !== "posted" || document.party_id !== state.partyId) {
      throw new Error(`Choose a posted ${side === "customer" ? "invoice of this customer" : "purchase invoice of this supplier"}.`);
    }
    if (document.currency_code !== state.currencyCode) {
      throw new Error(`Cannot apply ${state.currencyCode} credit to a ${document.currency_code} document.`);
    }
    if (sqlite.prepare(`SELECT 1 FROM ${t.noteAllocationTable} WHERE ${t.noteAllocationColumn} = ? AND ${t.allocationDocumentColumn} = ?`).get(state.sourceId, document.id)) {
      throw new Error(`${state.number} is already applied to ${document.number}. Remove that allocation and apply the full amount.`);
    }
    const open = getOpenState(sqlite, config, document.id);
    if (!open || open.foreign_open_minor <= 0) throw new Error(`${document.number} is already fully settled.`);
    if (amountMinor > open.foreign_open_minor) {
      throw new Error(`Amount exceeds the ${formatMinor(sqlite, open.foreign_open_minor, document.currency_code)} still open on ${document.number}.`);
    }
    const documentCarrying = proportionalCarryingRelease(amountMinor, open.foreign_open_minor, open.base_carrying_minor);
    const noteBaseConsumed = proportionalCarryingRelease(amountMinor, state.unallocatedMinor, state.unallocatedBaseMinor);
    const realizedFx = noteBaseConsumed - documentCarrying;
    const date = [state.date, document.invoice_date].sort().at(-1)!;
    assertDateNotLocked(sqlite, date, "Credit allocation");

    const allocationId = randomUUID();
    if (side === "customer") {
      sqlite.prepare(`
        INSERT INTO sales_credit_note_allocations (
          id, credit_note_id, sales_invoice_id, amount_minor, foreign_amount_allocated,
          base_carrying_amount_released, settlement_base_amount, realized_fx_amount
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(allocationId, state.sourceId, document.id, amountMinor, amountMinor, documentCarrying, noteBaseConsumed, realizedFx);
    } else {
      sqlite.prepare(`
        INSERT INTO debit_note_allocations (
          id, debit_note_id, purchase_invoice_id, amount_minor,
          base_carrying_amount_released, settlement_base_amount, realized_fx_amount
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(allocationId, state.sourceId, document.id, amountMinor, documentCarrying, noteBaseConsumed, realizedFx);
    }
    postCreditAllocationFx(sqlite, config, {
      allocationId,
      paymentNumber: state.number,
      partyId: state.partyId,
      documentNumber: document.number,
      date,
      realizedFxMinor: realizedFx,
    }, t.noteFxSourceType);
    return { allocationId, noteNumber: state.number, documentNumber: document.number, amountMinor, currencyCode: state.currencyCode, partyId: state.partyId };
  }).immediate();

  recordActivity(businessId, {
    userId,
    action: "updated",
    entityType: t.noteEntityType,
    entityId: data.noteId,
    entityNumber: applied.noteNumber,
    summary: `Applied ${formatMinor(sqlite, applied.amountMinor, applied.currencyCode)} of ${applied.noteNumber} credit to ${applied.documentNumber}`,
    details: { documentId: data.documentId, amountMinor: applied.amountMinor, currency: applied.currencyCode, allocationId: applied.allocationId },
  });
  return applied;
}

export function applyCreditNoteToInvoice(businessId: string, userId: string, input: ApplyNoteCreditInput) {
  assertMutationPermission(businessId, userId, "sales", "post");
  return applyNoteCredit(businessId, userId, "customer", input);
}

export function applyDebitNoteToPurchaseInvoice(businessId: string, userId: string, input: ApplyNoteCreditInput) {
  assertMutationPermission(businessId, userId, "purchases", "post");
  return applyNoteCredit(businessId, userId, "supplier", input);
}

/** Applies credit from any source (receipt/payment or note) to an open document of the same party. */
export function applyPartyCredit(businessId: string, userId: string, side: PartySide, input: ApplyPartyCreditInput) {
  const t = sideSql[side];
  assertMutationPermission(businessId, userId, t.module, "post");
  const data = applyPartyCreditInputSchema.parse(input);
  if (data.sourceKind === "note") {
    return applyNoteCredit(businessId, userId, side, { noteId: data.sourceId, documentId: data.documentId, amount: data.amount });
  }
  const { sqlite } = getBusinessDb(businessId, userId);
  const config = side === "customer" ? receiptConfig : supplierPaymentConfig;
  const applied = sqlite.transaction(() => {
    const state = getCreditState(sqlite, side, "payment", data.sourceId);
    if (!state || state.documentStatus !== "posted") throw new Error("Only a posted payment's credit can be applied.");
    const document = sqlite.prepare(`SELECT ${t.documentNumberColumn} AS number FROM ${t.documentTable} WHERE id = ?`).get(data.documentId) as { number: string } | undefined;
    const result = applySettlementCredit(sqlite, config, { paymentId: data.sourceId, documentId: data.documentId, amount: data.amount });
    return { ...result, number: state.number, documentNumber: document?.number ?? "", currencyCode: state.currencyCode };
  }).immediate();
  recordActivity(businessId, {
    userId,
    action: "updated",
    entityType: t.paymentEntityType,
    entityId: data.sourceId,
    entityNumber: applied.number,
    summary: `Applied ${formatMinor(sqlite, applied.allocatedMinor, applied.currencyCode)} of ${applied.number} credit to ${applied.documentNumber}`,
    details: { documentId: data.documentId, amountMinor: applied.allocatedMinor, currency: applied.currencyCode, allocationId: applied.allocationId },
  });
  return applied;
}

/**
 * Customer refund: pays unallocated credit back out of the bank.
 *   Dr Accounts Receivable (credit's carrying value) / Cr Bank (amount at the refund rate)
 * Supplier refund: receives unallocated credit back into the bank.
 *   Dr Bank (amount at the refund rate) / Cr Accounts Payable (credit's carrying value)
 * Any difference between the two base amounts is realized FX. The credit comes
 * from a note or from the unallocated part of a receipt / supplier payment.
 */
function createRefund(businessId: string, userId: string, side: PartySide, input: PartyRefundInput) {
  const t = sideSql[side];
  assertMutationPermission(businessId, userId, t.module, "post");
  const data = partyRefundInputSchema.parse(input);
  const kind: CreditSourceKind = data.sourceKind;
  const sourceId = data.sourceId || data.noteId;
  const s = sourceSql(side, kind);
  const { sqlite } = getBusinessDb(businessId, userId);
  const refundTable = t.refundTable;
  const refund = sqlite.transaction(() => {
    const state = getCreditState(sqlite, side, kind, sourceId);
    if (!state || state.documentStatus !== "posted") throw new Error("Only posted credit can be refunded.");
    if (data.date < state.date) throw new Error(`The refund cannot be dated before ${state.number}.`);
    assertDateNotLocked(sqlite, data.date, side === "customer" ? "Customer refund" : "Supplier refund");
    const rate = resolveRateSnapshot(sqlite, {
      currencyCode: state.currencyCode,
      exchangeRateToBase: data.exchangeRateToBase,
      exchangeRateDate: data.exchangeRateDate,
      exchangeRateSource: data.exchangeRateSource,
      relevantDate: data.date,
      enforceVatPolicy: false,
    });
    const amountMinor = parseCurrencyAmountToMinor(data.amount, rate.currencyMinorUnit);
    if (amountMinor <= 0) throw new Error("Refund amount must be greater than zero.");
    if (amountMinor > state.unallocatedMinor) {
      throw new Error(`Only ${formatMinor(sqlite, state.unallocatedMinor, state.currencyCode)} of ${state.number} is available to refund.`);
    }
    const bank = sqlite.prepare("SELECT id FROM accounts WHERE id = ? AND is_active = 1 AND subtype IN ('bank', 'cash')").get(data.bankAccountId);
    if (!bank) throw new Error("Choose an active Bank or Cash account.");
    // A foreign-currency bank account only moves its own currency; its line then
    // also carries the amount in that currency.
    const bankCurrency = assertBankAcceptsCurrency(sqlite, data.bankAccountId, state.currencyCode, "refund");
    const bankCurrencyAmount = bankCurrency.isBase ? null : (side === "customer" ? -amountMinor : amountMinor);
    const settings = accountingSettings(sqlite);
    const controlAccountId = side === "customer" ? settings.accounts_receivable_account_id : settings.accounts_payable_account_id;
    if (!controlAccountId) throw new Error(`${side === "customer" ? "Accounts receivable" : "Accounts payable"} account is not configured.`);

    const bankBase = convertToBase(amountMinor, rate.currencyMinorUnit, rate.baseMinorUnit, rate.exchangeRateToBase);
    const carrying = proportionalCarryingRelease(amountMinor, state.unallocatedMinor, state.unallocatedBaseMinor);
    // Customer: AR is debited `carrying` while bank is credited `bankBase`; a
    // positive difference is a gain. Supplier: the mirror image.
    const realizedFx = side === "customer" ? carrying - bankBase : bankBase - carrying;
    if (realizedFx !== 0 && (!settings.realized_fx_gain_account_id || !settings.realized_fx_loss_account_id)) {
      throw new Error("Choose the exchange gain and loss accounts in Settings → Currencies first.");
    }
    const id = randomUUID();
    const number = nextRefundNumber(sqlite, refundTable, side === "customer" ? "CRF-" : "SRF-");
    const now = new Date().toISOString();
    const party = side === "customer" ? { customerId: state.partyId } : { supplierId: state.partyId };
    const label = side === "customer" ? `Customer refund ${number} for ${state.number}` : `Supplier refund ${number} for ${state.number}`;
    const lines: JournalLineInput[] = side === "customer"
      ? [
          { accountId: controlAccountId, description: label, debitMinor: carrying, ...party, reference: number },
          { accountId: data.bankAccountId, description: label, creditMinor: bankBase, reference: number, currencyAmountMinor: bankCurrencyAmount },
        ]
      : [
          { accountId: data.bankAccountId, description: label, debitMinor: bankBase, reference: number, currencyAmountMinor: bankCurrencyAmount },
          { accountId: controlAccountId, description: label, creditMinor: carrying, ...party, reference: number },
        ];
    if (realizedFx > 0) {
      lines.push({ accountId: settings.realized_fx_gain_account_id!, description: `Realized FX gain on ${number}`, creditMinor: realizedFx, reference: number });
    } else if (realizedFx < 0) {
      lines.push({ accountId: settings.realized_fx_loss_account_id!, description: `Realized FX loss on ${number}`, debitMinor: -realizedFx, reference: number });
    }

    assertDocumentCapacity(businessId, sqlite, refundTable);
    sqlite.prepare(`
      INSERT INTO ${refundTable} (
        id, refund_number, ${t.partyColumn}, date, bank_account_id, amount_minor,
        currency_code, exchange_rate_to_base, exchange_rate_date, exchange_rate_source,
        base_amount_minor, released_carrying_amount_minor, realized_fx_amount_minor,
        reference, description, document_status, created_by, created_at, posted_at, voided_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?, ?, ?, NULL)
    `).run(
      id, number, state.partyId,
      data.date, data.bankAccountId, amountMinor,
      rate.currencyCode, rate.exchangeRateToBase, rate.exchangeRateDate, rate.exchangeRateSource,
      bankBase, carrying, realizedFx, data.reference || null, data.description || null, userId, now, now,
    );
    sqlite.prepare(`INSERT INTO ${t.refundLineTable} (id, refund_id, ${s.refundColumn}, amount_minor, released_carrying_amount_minor, realized_fx_amount_minor, position) VALUES (?, ?, ?, ?, ?, ?, 1)`)
      .run(randomUUID(), id, sourceId, amountMinor, carrying, realizedFx);
    postTransaction(sqlite, {
      sourceType: side === "customer" ? "customer_refund" : "supplier_refund",
      sourceId: id,
      date: data.date,
      description: label,
      lines,
    });
    return { id, number, sourceNumber: state.number, amountMinor, currencyCode: state.currencyCode, partyId: state.partyId };
  }).immediate();

  recordActivity(businessId, {
    userId,
    action: "posted",
    // Logged against the credit's source: refunds are listed (and voided) on its page.
    entityType: s.entityType,
    entityId: sourceId,
    entityNumber: refund.sourceNumber,
    summary: `${side === "customer" ? "Refunded" : "Received refund of"} ${formatMinor(sqlite, refund.amountMinor, refund.currencyCode)} ${side === "customer" ? "to customer" : "from supplier"} from ${refund.sourceNumber} (${refund.number})`,
    details: { refundId: refund.id, refundNumber: refund.number, partyId: refund.partyId, amountMinor: refund.amountMinor, currency: refund.currencyCode, bankAccountId: data.bankAccountId, date: data.date },
  });
  return { id: refund.id, refundNumber: refund.number };
}

export function createCustomerRefund(businessId: string, userId: string, input: PartyRefundInput) {
  assertMutationPermission(businessId, userId, "sales", "post");
  return createRefund(businessId, userId, "customer", input);
}

export function createSupplierRefund(businessId: string, userId: string, input: PartyRefundInput) {
  assertMutationPermission(businessId, userId, "purchases", "post");
  return createRefund(businessId, userId, "supplier", input);
}

function voidRefund(businessId: string, userId: string, side: PartySide, refundId: string) {
  const t = sideSql[side];
  assertMutationPermission(businessId, userId, t.module, "delete");
  const { sqlite } = getBusinessDb(businessId, userId);
  const refundTable = t.refundTable;
  const sourceType = side === "customer" ? "customer_refund" : "supplier_refund";
  const refund = sqlite.prepare(`
    SELECT r.id, r.refund_number, r.date, r.document_status, r.amount_minor, r.currency_code,
      l.${t.refundNoteColumn} AS note_id, l.${t.refundPaymentColumn} AS payment_id,
      COALESCE(n.${t.noteNumberColumn}, p.${t.paymentNumberColumn}) AS source_number
    FROM ${refundTable} r
    INNER JOIN ${t.refundLineTable} l ON l.refund_id = r.id AND l.position = 1
    LEFT JOIN ${t.noteTable} n ON n.id = l.${t.refundNoteColumn}
    LEFT JOIN ${t.paymentTable} p ON p.id = l.${t.refundPaymentColumn}
    WHERE r.id = ?
  `).get(refundId) as { id: string; refund_number: string; date: string; document_status: string; amount_minor: number; currency_code: string; note_id: string | null; payment_id: string | null; source_number: string } | undefined;
  if (!refund) throw new Error("Refund not found.");
  if (refund.document_status !== "posted") throw new Error("Only a posted refund can be voided.");
  const today = getBusinessTodayIso();
  sqlite.transaction(() => {
    assertDateNotLocked(sqlite, refund.date, "Refund void");
    assertDateNotLocked(sqlite, today, "Refund void");
    const journal = sqlite.prepare("SELECT id FROM journal_entries WHERE source_type = ? AND source_id = ?").get(sourceType, refundId) as { id: string } | undefined;
    if (journal && sqlite.prepare("SELECT 1 FROM bank_reconciliation_items WHERE journal_entry_id = ? LIMIT 1").get(journal.id)) {
      throw new Error("Cannot void a refund included in a bank reconciliation.");
    }
    reverseTransaction(sqlite, {
      originalSourceType: sourceType,
      originalSourceId: refundId,
      reversalSourceType: `${sourceType}_void`,
      reversalSourceId: refundId,
      date: today,
      description: `Void refund ${refund.refund_number}`,
    });
    const now = new Date().toISOString();
    sqlite.prepare(`UPDATE ${refundTable} SET document_status = 'void', voided_at = ? WHERE id = ?`).run(now, refundId);
  }).immediate();
  const fromNote = refund.note_id !== null;
  recordActivity(businessId, {
    userId,
    action: "voided",
    entityType: fromNote ? t.noteEntityType : t.paymentEntityType,
    entityId: (fromNote ? refund.note_id : refund.payment_id)!,
    entityNumber: refund.source_number,
    summary: `Voided refund ${refund.refund_number} (${formatMinor(sqlite, refund.amount_minor, refund.currency_code)}) on ${refund.source_number}`,
    details: { refundId, refundNumber: refund.refund_number },
  });
}

export function voidCustomerRefund(businessId: string, userId: string, refundId: string) {
  assertMutationPermission(businessId, userId, "sales", "delete");
  voidRefund(businessId, userId, "customer", refundId);
}

export function voidSupplierRefund(businessId: string, userId: string, refundId: string) {
  assertMutationPermission(businessId, userId, "purchases", "delete");
  voidRefund(businessId, userId, "supplier", refundId);
}

/**
 * Removes one allocation of party credit from a document: the document's open
 * balance goes back up and the credit returns to its source. Realized FX the
 * allocation booked is undone on the allocation date: a later application's
 * own FX journal is reversed; FX booked inside the receipt/payment journal
 * itself gets a counter-entry that a later void of the payment also reverses.
 * A note cannot be removed from its own source invoice (edit or void the note).
 */
export function removeCreditAllocation(
  businessId: string,
  userId: string,
  side: PartySide,
  kind: CreditSourceKind,
  allocationId: string,
) {
  const t = sideSql[side];
  assertMutationPermission(businessId, userId, t.module, "post");
  const s = sourceSql(side, kind);
  const { sqlite } = getBusinessDb(businessId, userId);
  const config = side === "customer" ? receiptConfig : supplierPaymentConfig;
  const removed = sqlite.transaction(() => {
    const allocation = sqlite.prepare(`
      SELECT a.id, a.${s.allocationColumn} AS source_id, a.${t.allocationDocumentColumn} AS document_id,
        ${s.allocationForeignExpr} AS amount_minor, a.base_carrying_amount_released,
        ${s.allocationBaseExpr} AS settlement_base_amount, COALESCE(a.realized_fx_amount, 0) AS realized_fx_amount,
        n.${s.numberColumn} AS source_number, n.${s.dateColumn} AS source_date, n.document_status AS source_status,
        n.currency_code, n.${t.partyColumn} AS party_id,
        d.${t.documentNumberColumn} AS document_number, d.invoice_date AS document_date
        ${kind === "note" ? `, n.${t.noteSourceColumn} AS note_source_document_id` : ""}
      FROM ${s.allocationTable} a
      INNER JOIN ${s.table} n ON n.id = a.${s.allocationColumn}
      INNER JOIN ${t.documentTable} d ON d.id = a.${t.allocationDocumentColumn}
      WHERE a.id = ?
    `).get(allocationId) as {
      id: string; source_id: string; document_id: string; amount_minor: number; base_carrying_amount_released: number;
      settlement_base_amount: number; realized_fx_amount: number; source_number: string; source_date: string;
      source_status: string; currency_code: string; party_id: string; document_number: string; document_date: string;
      note_source_document_id?: string | null;
    } | undefined;
    if (!allocation) throw new Error("Allocation not found.");
    if (allocation.source_status !== "posted") throw new Error(`Only allocations of a posted ${kind === "note" ? "note" : "payment"} can be removed.`);
    if (kind === "note" && allocation.note_source_document_id === allocation.document_id) {
      throw new Error(`${allocation.source_number} was issued against ${allocation.document_number}. Edit or void the note instead.`);
    }
    const allocationDate = [allocation.source_date, allocation.document_date].sort().at(-1)!;
    assertDateNotLocked(sqlite, allocationDate, "Removing an allocation");

    const removalId = randomUUID();
    const description = `Remove ${allocation.source_number} from ${allocation.document_number}`;
    if (allocation.realized_fx_amount !== 0) {
      const ownFxJournal = sqlite.prepare("SELECT 1 FROM journal_entries WHERE source_type = ? AND source_id = ?").get(s.fxSourceType, allocationId);
      if (ownFxJournal) {
        reverseTransaction(sqlite, {
          originalSourceType: s.fxSourceType,
          originalSourceId: allocationId,
          reversalSourceType: `${s.fxSourceType}_void`,
          reversalSourceId: allocationId,
          date: allocationDate,
          description: `Reverse FX: ${description}`,
        });
      } else if (kind === "payment") {
        const lines = creditAllocationFxLines(sqlite, config, {
          paymentNumber: allocation.source_number,
          partyId: allocation.party_id,
          documentNumber: allocation.document_number,
          realizedFxMinor: allocation.realized_fx_amount,
          description: `Reverse FX: ${description}`,
        }).map((line) => ({ ...line, debitMinor: line.creditMinor, creditMinor: line.debitMinor }));
        postTransaction(sqlite, {
          sourceType: t.paymentRemovalSourceType,
          sourceId: removalId,
          date: allocationDate,
          description: `Reverse FX: ${description}`,
          lines,
        });
      }
    }

    sqlite.prepare(`
      INSERT INTO credit_allocation_removals (
        id, side, source_kind, source_id, allocation_id, document_id, amount_minor,
        base_carrying_amount_released, settlement_base_amount, realized_fx_amount,
        allocation_date, removed_by, removed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      removalId, side, kind, allocation.source_id, allocationId, allocation.document_id, allocation.amount_minor,
      allocation.base_carrying_amount_released, allocation.settlement_base_amount, allocation.realized_fx_amount,
      allocationDate, userId, new Date().toISOString(),
    );
    sqlite.prepare(`DELETE FROM ${s.allocationTable} WHERE id = ?`).run(allocationId);
    return allocation;
  }).immediate();

  recordActivity(businessId, {
    userId,
    action: "updated",
    entityType: s.entityType,
    entityId: removed.source_id,
    entityNumber: removed.source_number,
    summary: `Removed ${formatMinor(sqlite, removed.amount_minor, removed.currency_code)} of ${removed.source_number} from ${removed.document_number}`,
    details: { allocationId, documentId: removed.document_id, amountMinor: removed.amount_minor, currency: removed.currency_code },
  });
  return { sourceId: removed.source_id, documentId: removed.document_id };
}

export type CreditActivity = {
  refunds: Array<{ id: string; refundNumber: string; date: string; amountMinor: number; documentStatus: string; reference: string | null; bankAccountName: string }>;
  applications: Array<{ allocationId: string; documentId: string; documentNumber: string; date: string; amountMinor: number; isSource: boolean }>;
  removals: Array<{ id: string; documentId: string; documentNumber: string; amountMinor: number; removedAt: string }>;
};

/** Applications, refunds and removed applications of one credit source, for its page. */
export function getCreditActivity(businessId: string, userId: string, side: PartySide, kind: CreditSourceKind, sourceId: string): CreditActivity {
  const { sqlite } = getBusinessDb(businessId, userId);
  const t = sideSql[side];
  const s = sourceSql(side, kind);
  const refunds = sqlite.prepare(`
    SELECT r.id, r.refund_number, r.date, l.amount_minor, r.document_status, r.reference, COALESCE((SELECT ba.name FROM bank_accounts ba WHERE ba.ledger_account_id = a.id AND ba.is_active = 1 ORDER BY ba.name LIMIT 1), a.name) AS bank_account_name
    FROM ${t.refundTable} r INNER JOIN ${t.refundLineTable} l ON l.refund_id = r.id INNER JOIN accounts a ON a.id = r.bank_account_id
    WHERE l.${s.refundColumn} = ? ORDER BY r.date, r.created_at
  `).all(sourceId) as { id: string; refund_number: string; date: string; amount_minor: number; document_status: string; reference: string | null; bank_account_name: string }[];
  const sourceExpr = kind === "note" ? `CASE WHEN n.${t.noteSourceColumn} = d.id THEN 1 ELSE 0 END` : "0";
  const applications = sqlite.prepare(`
    SELECT a.id AS allocation_id, d.id AS document_id, d.${t.documentNumberColumn} AS document_number,
      MAX(n.${s.dateColumn}, d.invoice_date) AS date, ${s.allocationForeignExpr} AS amount_minor,
      ${sourceExpr} AS is_source
    FROM ${s.allocationTable} a
    INNER JOIN ${t.documentTable} d ON d.id = a.${t.allocationDocumentColumn}
    INNER JOIN ${s.table} n ON n.id = a.${s.allocationColumn}
    WHERE a.${s.allocationColumn} = ?
    ORDER BY is_source DESC, date, d.${t.documentNumberColumn}
  `).all(sourceId) as { allocation_id: string; document_id: string; document_number: string; date: string; amount_minor: number; is_source: number }[];
  const removals = sqlite.prepare(`
    SELECT r.id, r.document_id, d.${t.documentNumberColumn} AS document_number, r.amount_minor, r.removed_at
    FROM credit_allocation_removals r INNER JOIN ${t.documentTable} d ON d.id = r.document_id
    WHERE r.side = ? AND r.source_kind = ? AND r.source_id = ?
    ORDER BY r.removed_at
  `).all(side, kind, sourceId) as { id: string; document_id: string; document_number: string; amount_minor: number; removed_at: string }[];
  return {
    refunds: refunds.map((row) => ({
      id: row.id, refundNumber: row.refund_number, date: row.date, amountMinor: row.amount_minor,
      documentStatus: row.document_status, reference: row.reference, bankAccountName: row.bank_account_name,
    })),
    applications: applications.map((row) => ({
      allocationId: row.allocation_id, documentId: row.document_id, documentNumber: row.document_number,
      date: row.date, amountMinor: row.amount_minor, isSource: row.is_source === 1,
    })),
    removals: removals.map((row) => ({
      id: row.id, documentId: row.document_id, documentNumber: row.document_number, amountMinor: row.amount_minor, removedAt: row.removed_at,
    })),
  };
}

/** Everything a source document's page needs to show and act on its credit. */
export function getCreditPanelData(businessId: string, userId: string, side: PartySide, kind: CreditSourceKind, sourceId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const state = getCreditState(sqlite, side, kind, sourceId);
  if (!state || state.documentStatus !== "posted") return null;
  return {
    kind,
    sourceId,
    sourceNumber: state.number,
    sourceDate: state.date,
    currencyCode: state.currencyCode,
    minorUnit: getCurrency(sqlite, state.currencyCode).minor_unit,
    unallocatedMinor: state.unallocatedMinor,
    openDocuments: state.unallocatedMinor > 0
      ? listOpenDocumentsForCredit(businessId, userId, side, state.partyId, state.currencyCode)
        .filter((document) => !documentsAppliedBy(sqlite, side, kind, sourceId).has(document.id))
      : [],
    bankAccounts: refundBankAccounts(sqlite, state.currencyCode),
    ...getCreditActivity(businessId, userId, side, kind, sourceId),
  };
}

export function getNoteCreditPanelData(businessId: string, userId: string, side: PartySide, noteId: string) {
  return getCreditPanelData(businessId, userId, side, "note", noteId);
}

/** Documents a credit source already has an allocation on (one allocation per pair). */
function documentsAppliedBy(sqlite: Database.Database, side: PartySide, kind: CreditSourceKind, sourceId: string) {
  const s = sourceSql(side, kind);
  return new Set((sqlite.prepare(`SELECT ${sideSql[side].allocationDocumentColumn} AS id FROM ${s.allocationTable} WHERE ${s.allocationColumn} = ?`)
    .all(sourceId) as { id: string }[]).map((row) => row.id));
}

/** Open posted documents of a party in one currency, for the apply-credit picker. */
function listOpenDocumentsForCredit(businessId: string, userId: string, side: PartySide, partyId: string, currencyCode: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const t = sideSql[side];
  const config = side === "customer" ? receiptConfig : supplierPaymentConfig;
  const rows = sqlite.prepare(`
    SELECT id, ${t.documentNumberColumn} AS number, invoice_date AS date FROM ${t.documentTable}
    WHERE ${t.partyColumn} = ? AND currency_code = ? AND document_status = 'posted'
    ORDER BY invoice_date, ${t.documentNumberColumn}
  `).all(partyId, currencyCode) as { id: string; number: string; date: string }[];
  return rows
    .map((row) => ({ ...row, openMinor: getOpenState(sqlite, config, row.id)?.foreign_open_minor ?? 0 }))
    .filter((row) => row.openMinor > 0);
}

type OpenDocument = { id: string; number: string; date: string; openMinor: number };

export type PartyCreditOverview = {
  sources: Array<CreditState & { minorUnit: number; openDocuments: OpenDocument[]; bankAccounts: Array<{ id: string; name: string }> }>;
  /** Available credit in base currency (carrying value). */
  totalBaseMinor: number;
};

/** A party's available credit with its make-up, for the customer/supplier page. */
export function getPartyCreditOverview(businessId: string, userId: string, side: PartySide, partyId: string): PartyCreditOverview {
  const { sqlite } = getBusinessDb(businessId, userId);
  const credits = listPartyCredits(businessId, userId, side, partyId);
  const openByCurrency = new Map<string, OpenDocument[]>();
  const banksByCurrency = new Map<string, Array<{ id: string; name: string }>>();
  for (const code of new Set(credits.map((credit) => credit.currencyCode))) {
    openByCurrency.set(code, listOpenDocumentsForCredit(businessId, userId, side, partyId, code));
    banksByCurrency.set(code, refundBankAccounts(sqlite, code));
  }
  const sources = credits.map((state) => {
    const applied = documentsAppliedBy(sqlite, side, state.kind, state.sourceId);
    return {
      ...state,
      minorUnit: getCurrency(sqlite, state.currencyCode).minor_unit,
      openDocuments: (openByCurrency.get(state.currencyCode) ?? []).filter((document) => !applied.has(document.id)),
      bankAccounts: banksByCurrency.get(state.currencyCode) ?? [],
    };
  });
  return {
    sources,
    totalBaseMinor: sources.reduce((sum, source) => sum + source.unallocatedBaseMinor, 0),
  };
}

/**
 * Bank and cash accounts a refund in this currency can go through: base
 * currency accounts and foreign accounts held in the same currency. Named as
 * on the Banking screens (the bank account's name, else the ledger account's).
 */
function refundBankAccounts(sqlite: Database.Database, currencyCode: string) {
  return sqlite.prepare(`
    SELECT DISTINCT a.id,
      COALESCE((SELECT named.name FROM bank_accounts named WHERE named.ledger_account_id = a.id AND named.is_active = 1 ORDER BY named.name LIMIT 1), a.name) AS name
    FROM accounts a
    LEFT JOIN bank_accounts ba ON ba.ledger_account_id = a.id
    WHERE a.is_active = 1 AND a.subtype IN ('bank', 'cash')
      AND (ba.currency_code IS NULL OR ba.currency_code = ? OR ba.currency_code = (SELECT base_currency_code FROM business_currency_settings WHERE id = 'default'))
    ORDER BY 2
  `).all(currencyCode) as { id: string; name: string }[];
}

/** Journal source types written by party credit, other than the source documents' own. */
export const CREDIT_JOURNAL_SOURCE_TYPES = [
  "customer_refund", "customer_refund_void", "supplier_refund", "supplier_refund_void",
  "receipt_credit_allocation", "receipt_credit_allocation_void",
  "supplier_payment_credit_allocation", "supplier_payment_credit_allocation_void",
  "sales_credit_note_allocation", "sales_credit_note_allocation_void",
  "debit_note_allocation", "debit_note_allocation_void",
  "receipt_allocation_removal", "receipt_allocation_removal_void",
  "supplier_payment_allocation_removal", "supplier_payment_allocation_removal_void",
] as const;

const sourcePaths = {
  customer: { payment: "sales/receipts", note: "sales/credit-notes" },
  supplier: { payment: "purchases/payments", note: "purchases/debit-notes" },
};

/**
 * The document behind a refund, credit-application or allocation-removal
 * journal (a receipt, payment, credit note or debit note), as a path under the
 * business; null when it cannot be found. Allocations may have been removed
 * since, so the removal log is searched too.
 */
export function resolveCreditJournalSource(businessId: string, userId: string, sourceType: string, sourceId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const type = sourceType.replace(/_void$/, "");
  const path = (side: PartySide, kind: CreditSourceKind, id: string | null | undefined) =>
    id ? { side, path: `${sourcePaths[side][kind]}/${id}` } : null;
  const one = <T,>(query: string, ...params: unknown[]) => sqlite.prepare(query).get(...params) as T | undefined;

  if (type === "customer_refund" || type === "supplier_refund") {
    const side: PartySide = type === "customer_refund" ? "customer" : "supplier";
    const t = sideSql[side];
    const row = one<{ note_id: string | null; payment_id: string | null }>(
      `SELECT ${t.refundNoteColumn} AS note_id, ${t.refundPaymentColumn} AS payment_id FROM ${t.refundLineTable} WHERE refund_id = ? ORDER BY position`, sourceId);
    if (!row) return null;
    return row.note_id ? path(side, "note", row.note_id) : path(side, "payment", row.payment_id);
  }
  if (type === "receipt_allocation_removal" || type === "supplier_payment_allocation_removal") {
    const row = one<{ side: PartySide; source_kind: CreditSourceKind; source_id: string }>(
      "SELECT side, source_kind, source_id FROM credit_allocation_removals WHERE id = ?", sourceId);
    return row ? path(row.side, row.source_kind, row.source_id) : null;
  }
  const allocations: Record<string, { side: PartySide; kind: CreditSourceKind }> = {
    receipt_credit_allocation: { side: "customer", kind: "payment" },
    supplier_payment_credit_allocation: { side: "supplier", kind: "payment" },
    sales_credit_note_allocation: { side: "customer", kind: "note" },
    debit_note_allocation: { side: "supplier", kind: "note" },
  };
  const target = allocations[type];
  if (!target) return null;
  const s = sourceSql(target.side, target.kind);
  const live = one<{ source_id: string }>(`SELECT ${s.allocationColumn} AS source_id FROM ${s.allocationTable} WHERE id = ?`, sourceId);
  const removed = live ? undefined : one<{ source_id: string }>(
    "SELECT source_id FROM credit_allocation_removals WHERE allocation_id = ? AND side = ? AND source_kind = ?", sourceId, target.side, target.kind);
  return path(target.side, target.kind, live?.source_id ?? removed?.source_id);
}

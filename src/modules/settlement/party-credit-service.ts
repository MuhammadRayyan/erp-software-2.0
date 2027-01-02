import { keepVersion } from "@/modules/history/history-service";
import { removePosting } from "@/modules/accounting/services/posting-amendment-service";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { getBusinessDb } from "@/core/db/business";
import { assertDateNotLocked, closedPeriodText } from "@/modules/accounting/services/financial-lock-service";
import { postTransaction } from "@/modules/accounting/services/posting-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { minorToCurrencyInput, parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { getCurrency } from "@/modules/currency/currency";
import { receiptConfig } from "@/modules/receipts/receipt-service";
import { supplierPaymentConfig } from "@/modules/supplier-payments/supplier-payment-service";
import { formatMinor, getCreditState, listOpenCredits, sideSql, sourceSql, type CreditSourceKind, type CreditState, type NoteCreditState, type PartySide } from "./credit-sources";
import { allocateNoteCredit, coverWithSourceNotes, sourceDocumentsOf } from "./note-credit";
import {
  applyNoteCreditInputSchema,
  applyPartyCreditInputSchema,
  type ApplyNoteCreditInput,
  type ApplyPartyCreditInput,
} from "./party-credit-input";
import { moneyAccounts, startingAccount, takesCurrency } from "@/modules/banking/money-accounts";
import { restMessage } from "./closed-words";
import { LinkedError } from "@/lib/document-links";
import { allocationFxBeside, applySettlementCredit, creditAllocationFxLines, getOpenState } from "./settlement-service";

export { getCreditState, type CreditSourceKind, type CreditState, type NoteCreditState, type PartySide } from "./credit-sources";
import { createRefund } from "./refund-service";

export { createCustomerRefund, createRefund, createSupplierRefund, voidCustomerRefund, voidSupplierRefund } from "./refund-service";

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
 * currency, refunded through a bank/cash account (refund-service.ts), and an
 * application can be removed again.
 *
 * Base amounts: a source's base value is what it moved in the control account.
 * Allocations record how much of that base they consumed
 * (`settlement_base_amount`) and how much document carrying value they released
 * (`base_carrying_amount_released`); the difference is realized FX and is
 * booked so the control account keeps tying out to the subledger.
 */

/** Posted receipts/payments and notes of a party that still have unused money, oldest first. */
export function listPartyCredits(businessId: string, userId: string, side: PartySide, partyId: string): CreditState[] {
  return listOpenCredits(getBusinessDb(businessId, userId).sqlite, side, partyId);
}

/** Posted notes of a party that still carry unallocated credit. */
export function listPartyNoteCredits(businessId: string, userId: string, side: PartySide, partyId: string): NoteCreditState[] {
  return listPartyCredits(businessId, userId, side, partyId)
    .filter((state) => state.kind === "note")
    .map((state) => ({ ...state, noteId: state.sourceId }));
}

/** Applies a note's unallocated credit to an open document of the same party; one it is on already gets more of it. */
function applyNoteCredit(businessId: string, userId: string, side: PartySide, input: ApplyNoteCreditInput) {
  const t = sideSql[side];
  assertMutationPermission(businessId, userId, t.module, "post");
  const data = applyNoteCreditInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const config = side === "customer" ? receiptConfig : supplierPaymentConfig;
  const applied = sqlite.transaction(() => {
    const state = getCreditState(sqlite, side, "note", data.noteId);
    if (!state || state.documentStatus !== "posted") throw new Error("Only what is unused on a posted note can be used.");
    const currency = getCurrency(sqlite, state.currencyCode);
    const amountMinor = parseCurrencyAmountToMinor(data.amount, currency.minor_unit);
    if (amountMinor <= 0) throw new Error("Amount must be greater than zero.");
    if (amountMinor > state.unallocatedMinor) {
      throw new Error(`Only ${formatMinor(sqlite, state.unallocatedMinor, state.currencyCode)} of ${state.number} is unused.`);
    }
    const document = sqlite.prepare(`
      SELECT id, ${t.documentNumberColumn} AS number, ${t.partyColumn} AS party_id, currency_code, invoice_date, document_status
      FROM ${t.documentTable} WHERE id = ?
    `).get(data.documentId) as { id: string; number: string; party_id: string; currency_code: string; invoice_date: string; document_status: string } | undefined;
    if (!document || document.document_status !== "posted" || document.party_id !== state.partyId) {
      throw new Error(`Choose a posted ${side === "customer" ? "invoice of this customer" : "purchase invoice of this supplier"}.`);
    }
    if (document.currency_code !== state.currencyCode) {
      throw new Error(`${state.number} is in ${state.currencyCode} and ${document.number} in ${document.currency_code}.`);
    }
    const open = getOpenState(sqlite, config, document.id);
    if (!open || open.foreign_open_minor <= 0) throw new Error(`${document.number} is already fully settled.`);
    if (amountMinor > open.foreign_open_minor) {
      throw new Error(`Only ${formatMinor(sqlite, open.foreign_open_minor, document.currency_code)} is still due on ${document.number}.`);
    }
    assertDateNotLocked(sqlite, [state.date, document.invoice_date].sort().at(-1)!, "Credit allocation");
    const { allocationId } = allocateNoteCredit(sqlite, config, state, document, amountMinor);
    return { allocationId, noteNumber: state.number, documentNumber: document.number, amountMinor, currencyCode: state.currencyCode, partyId: state.partyId };
  }).immediate();

  recordActivity(businessId, {
    userId,
    action: "updated",
    entityType: t.noteEntityType,
    entityId: data.noteId,
    entityNumber: applied.noteNumber,
    summary: `Used ${formatMinor(sqlite, applied.amountMinor, applied.currencyCode)} of ${applied.noteNumber} on ${applied.documentNumber}`,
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
    if (!state || state.documentStatus !== "posted") throw new Error(`Only what is unused on a posted ${side === "customer" ? "receipt" : "payment"} can be used.`);
    const document = sqlite.prepare(`SELECT ${t.documentNumberColumn} AS number FROM ${t.documentTable} WHERE id = ?`).get(data.documentId) as { number: string } | undefined;
    keepVersion(sqlite, { type: side === "customer" ? "receipt" : "supplier_payment", id: data.sourceId, action: "edited", userId });
    const result = applySettlementCredit(sqlite, config, { paymentId: data.sourceId, documentId: data.documentId, amount: data.amount });
    return { ...result, number: state.number, documentNumber: document?.number ?? "", currencyCode: state.currencyCode };
  }).immediate();
  recordActivity(businessId, {
    userId,
    action: "updated",
    entityType: t.paymentEntityType,
    entityId: data.sourceId,
    entityNumber: applied.number,
    summary: `Used ${formatMinor(sqlite, applied.allocatedMinor, applied.currencyCode)} of ${applied.number} on ${applied.documentNumber}`,
    details: { documentId: data.documentId, amountMinor: applied.allocatedMinor, currency: applied.currencyCode, allocationId: applied.allocationId },
  });
  return applied;
}

/** What one source gave in `applyAllCredit`, for its Undo. */
export type UsedCredit = { kind: CreditSourceKind; sourceId: string; number: string; allocationId: string; amountMinor: number };

/** Which of a party's unused money: one currency of it, or what one receipt, payment or note has left. */
export type UnusedMoneyOf = { partyId: string; currencyCode: string; source?: { kind: CreditSourceKind; sourceId: string } };

const unusedOf = (sqlite: Database.Database, side: PartySide, { partyId, currencyCode, source }: UnusedMoneyOf) =>
  listOpenCredits(sqlite, side, partyId).filter((credit) => credit.currencyCode === currencyCode && (!source || (credit.kind === source.kind && credit.sourceId === source.sourceId)));

/**
 * Puts unused money of the document's customer or supplier on it, oldest
 * first, until nothing is due on it any more: in one transaction, each source
 * with its own exchange difference and its own line in the log. A source whose
 * day is in a closed month is passed over. `source`: only what this receipt,
 * payment or note has; `amount`: this much of it and no less.
 */
export function applyAllCredit(businessId: string, userId: string, side: PartySide, documentId: string, options: { source?: UnusedMoneyOf["source"]; amount?: string } = {}): { used: UsedCredit[]; currencyCode: string; totalMinor: number; documentNumber: string } {
  const t = sideSql[side];
  assertMutationPermission(businessId, userId, t.module, "post");
  const { sqlite } = getBusinessDb(businessId, userId);
  const config = side === "customer" ? receiptConfig : supplierPaymentConfig;
  return sqlite.transaction(() => {
    const document = sqlite.prepare(`
      SELECT ${t.documentNumberColumn} AS number, ${t.partyColumn} AS partyId, currency_code AS currencyCode, invoice_date AS date
      FROM ${t.documentTable} WHERE id = ? AND document_status = 'posted'
    `).get(documentId) as { number: string; partyId: string; currencyCode: string; date: string } | undefined;
    if (!document) throw new Error("Invoice not found or not posted.");
    const minorUnit = getCurrency(sqlite, document.currencyCode, false).minor_unit;
    const dueMinor = getOpenState(sqlite, config, documentId).foreign_open_minor;
    if (dueMinor <= 0) throw new Error(`${document.number} is already fully settled.`);
    const wantedMinor = options.amount === undefined ? null : parseCurrencyAmountToMinor(options.amount, minorUnit);
    if (wantedMinor !== null && wantedMinor <= 0) throw new Error("Amount must be greater than zero.");
    if (wantedMinor !== null && wantedMinor > dueMinor) throw new Error(`Only ${formatMinor(sqlite, dueMinor, document.currencyCode)} is still due on ${document.number}.`);
    let leftMinor = wantedMinor ?? dueMinor;
    let closed: string | null = null;
    const used: UsedCredit[] = [];
    for (const { kind, sourceId, number, date, unallocatedMinor } of unusedOf(sqlite, side, { ...document, source: options.source })) {
      if (leftMinor <= 0) break;
      const closedText = closedPeriodText(sqlite, date > document.date ? date : document.date);
      if (closedText) {
        closed ??= closedText;
        continue;
      }
      const amountMinor = Math.min(leftMinor, unallocatedMinor);
      const { allocationId } = applyPartyCredit(businessId, userId, side, { sourceKind: kind, sourceId, documentId, amount: minorToCurrencyInput(amountMinor, minorUnit) });
      used.push({ kind, sourceId, number, allocationId, amountMinor });
      leftMinor -= amountMinor;
    }
    const totalMinor = used.reduce((sum, row) => sum + row.amountMinor, 0);
    if (closed && (!used.length || (wantedMinor !== null && leftMinor > 0))) throw new Error(`${closed} Open the period in Settings first.`);
    if (!used.length) throw new Error("Nothing is unused any more.");
    if (wantedMinor !== null && leftMinor > 0) throw new Error(`Only ${formatMinor(sqlite, totalMinor, document.currencyCode)} is unused.`);
    return { used, currencyCode: document.currencyCode, totalMinor, documentNumber: document.number };
  }).immediate();
}

/** Pays unused money back (or takes it back from a supplier), oldest first, as one refund. */
export function refundUnusedMoney(businessId: string, userId: string, side: PartySide, of: UnusedMoneyOf, input: { amount: string; date: string; bankAccountId: string; reference?: string }) {
  assertMutationPermission(businessId, userId, sideSql[side].module, "create");
  const { sqlite } = getBusinessDb(businessId, userId);
  const minorUnit = getCurrency(sqlite, of.currencyCode, false).minor_unit;
  const amountMinor = parseCurrencyAmountToMinor(input.amount, minorUnit);
  if (amountMinor <= 0) throw new Error("Amount must be greater than zero.");
  let leftMinor = amountMinor;
  const lines = unusedOf(sqlite, side, of).flatMap(({ kind, sourceId, unallocatedMinor }) => {
    const minor = Math.min(leftMinor, unallocatedMinor);
    leftMinor -= minor;
    return minor > 0 ? [{ sourceKind: kind, sourceId, amount: minorToCurrencyInput(minor, minorUnit) }] : [];
  });
  if (leftMinor > 0) throw new Error(lines.length ? `Only ${formatMinor(sqlite, amountMinor - leftMinor, of.currencyCode)} is unused.` : "Nothing is unused any more.");
  return createRefund(businessId, userId, side, { partyId: of.partyId, currencyCode: of.currencyCode, date: input.date, bankAccountId: input.bankAccountId, reference: input.reference, lines });
}

/** Takes back one step of `applyAllCredit`, and only that: what a source had on the document before stays on it. */
export function undoAppliedCredit(businessId: string, userId: string, side: PartySide, documentId: string, used: readonly Pick<UsedCredit, "kind" | "allocationId" | "amountMinor">[]) {
  const t = sideSql[side];
  assertMutationPermission(businessId, userId, t.module, "post");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const document = sqlite.prepare(`SELECT currency_code AS currencyCode FROM ${t.documentTable} WHERE id = ?`).get(documentId) as { currencyCode: string } | undefined;
    if (!document) throw new Error("Invoice not found or not posted.");
    const minorUnit = getCurrency(sqlite, document.currencyCode, false).minor_unit;
    for (const { kind, allocationId, amountMinor } of used.toReversed()) {
      const s = sourceSql(side, kind);
      const now = sqlite.prepare(`SELECT ${s.allocationForeignExpr} AS amount, a.${s.allocationColumn} AS sourceId FROM ${s.allocationTable} a WHERE a.id = ? AND a.${t.allocationDocumentColumn} = ?`)
        .get(allocationId, documentId) as { amount: number; sourceId: string } | undefined;
      if (!now || now.amount < amountMinor) throw new Error("It was changed since. Take it off under Paid with instead.");
      removeCreditAllocation(businessId, userId, side, kind, allocationId);
      if (now.amount > amountMinor) applyPartyCredit(businessId, userId, side, { sourceKind: kind, sourceId: now.sourceId, documentId, amount: minorToCurrencyInput(now.amount - amountMinor, minorUnit) });
    }
  }).immediate();
}

/**
 * Removes one allocation of party credit from a document: the document's open
 * balance goes back up and the credit returns to its source. Realized FX the
 * allocation booked is undone on the allocation date: a later application's
 * own FX journal goes; FX booked inside the receipt/payment journal
 * itself gets a counter-entry that goes with the payment when that is taken out.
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
    if (!allocation) throw new Error("It was taken off already.");
    if (allocation.source_status !== "posted") throw new Error(`${allocation.source_number} is not posted, so there is nothing to take off.`);
    if (kind === "note" && allocation.note_source_document_id === allocation.document_id) {
      throw new Error(`${allocation.source_number} was issued against ${allocation.document_number}. Edit or cancel the note instead.`);
    }
    if (kind === "payment") {
      const closed = sqlite.prepare(`SELECT closed_minor AS minor FROM ${s.table} WHERE id = ?`).get(allocation.source_id) as { minor: number };
      if (closed.minor) throw new LinkedError(restMessage(allocation.source_number, formatMinor(sqlite, closed.minor, allocation.currency_code)), [{ number: allocation.source_number, path: `${creditSourcePath(side, "payment", allocation.source_id)}/edit` }]);
    }
    const allocationDate = [allocation.source_date, allocation.document_date].sort().at(-1)!;
    assertDateNotLocked(sqlite, allocationDate, "Removing an allocation");

    keepVersion(sqlite, { type: kind === "note" ? (side === "customer" ? "sales_credit_note" : "debit_note") : side === "customer" ? "receipt" : "supplier_payment", id: allocation.source_id, action: "edited", userId });
    const removalId = randomUUID();
    const description = `Remove ${allocation.source_number} from ${allocation.document_number}`;
    // What has an entry of its own goes with it; the rest stands in the receipt's or payment's own entry.
    const ownEntryMinor = kind === "payment" ? allocation.realized_fx_amount - allocationFxBeside(sqlite, config, allocationId) : 0;
    removePosting(sqlite, s.fxSourceType, allocationId);
    if (ownEntryMinor !== 0) {
      const lines = creditAllocationFxLines(sqlite, config, {
        paymentNumber: allocation.source_number,
        partyId: allocation.party_id,
        documentNumber: allocation.document_number,
        realizedFxMinor: ownEntryMinor,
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
    // An invoice cancelled by a credit note stays settled: what its note got back covers it first,
    // and the notes of the document this came off cover that one.
    const ownSource = kind === "note" ? sourceDocumentsOf(sqlite, side, [allocation.source_id]) : [];
    coverWithSourceNotes(businessId, userId, sqlite, config, [...ownSource, allocation.document_id]);
    return allocation;
  }).immediate();

  recordActivity(businessId, {
    userId,
    action: "updated",
    entityType: s.entityType,
    entityId: removed.source_id,
    entityNumber: removed.source_number,
    summary: `Took ${formatMinor(sqlite, removed.amount_minor, removed.currency_code)} of ${removed.source_number} off ${removed.document_number}`,
    details: { allocationId, documentId: removed.document_id, amountMinor: removed.amount_minor, currency: removed.currency_code },
  });
  return { sourceId: removed.source_id, documentId: removed.document_id };
}

export type CreditActivity = {
  refunds: Array<{ id: string; refundNumber: string; date: string; amountMinor: number; documentStatus: string; reference: string | null; bankAccountName: string }>;
  applications: Array<{ allocationId: string; documentId: string; documentNumber: string; /** The supplier's own number. */ theirNumber: string | null; date: string; amountMinor: number; isSource: boolean }>;
};

/** Where the money of one receipt, payment or note is now: on documents and paid back. What was taken off again is in its history. */
export function getCreditActivity(businessId: string, userId: string, side: PartySide, kind: CreditSourceKind, sourceId: string): CreditActivity {
  const { sqlite } = getBusinessDb(businessId, userId);
  const t = sideSql[side];
  const s = sourceSql(side, kind);
  const refunds = sqlite.prepare(`
    SELECT r.id, r.refund_number, r.date, l.amount_minor, r.document_status, r.reference, COALESCE((SELECT ba.name FROM bank_accounts ba WHERE ba.ledger_account_id = a.id AND ba.is_active = 1 ORDER BY ba.name LIMIT 1), a.name) AS bank_account_name
    FROM ${t.refundTable} r INNER JOIN ${t.refundLineTable} l ON l.refund_id = r.id INNER JOIN accounts a ON a.id = r.bank_account_id
    WHERE l.${s.refundColumn} = ? AND r.document_status <> 'void' ORDER BY r.date, r.created_at
  `).all(sourceId) as { id: string; refund_number: string; date: string; amount_minor: number; document_status: string; reference: string | null; bank_account_name: string }[];
  const sourceExpr = kind === "note" ? `CASE WHEN n.${t.noteSourceColumn} = d.id THEN 1 ELSE 0 END` : "0";
  const applications = sqlite.prepare(`
    SELECT a.id AS allocation_id, d.id AS document_id, d.${t.documentNumberColumn} AS document_number,
      MAX(n.${s.dateColumn}, d.invoice_date) AS date, ${s.allocationForeignExpr} AS amount_minor,
      ${sourceExpr} AS is_source, ${side === "supplier" ? "NULLIF(d.supplier_invoice_number, '')" : "NULL"} AS their_number
    FROM ${s.allocationTable} a
    INNER JOIN ${t.documentTable} d ON d.id = a.${t.allocationDocumentColumn}
    INNER JOIN ${s.table} n ON n.id = a.${s.allocationColumn}
    WHERE a.${s.allocationColumn} = ?
    ORDER BY is_source DESC, date, d.${t.documentNumberColumn}
  `).all(sourceId) as { allocation_id: string; document_id: string; document_number: string; date: string; amount_minor: number; is_source: number; their_number: string | null }[];
  return {
    refunds: refunds.map((row) => ({
      id: row.id, refundNumber: row.refund_number, date: row.date, amountMinor: row.amount_minor,
      documentStatus: row.document_status, reference: row.reference, bankAccountName: row.bank_account_name,
    })),
    applications: applications.map((row) => ({
      allocationId: row.allocation_id, documentId: row.document_id, documentNumber: row.document_number, theirNumber: row.their_number,
      date: row.date, amountMinor: row.amount_minor, isSource: row.is_source === 1,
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
    partyId: state.partyId,
    currencyCode: state.currencyCode,
    minorUnit: getCurrency(sqlite, state.currencyCode, false).minor_unit,
    unallocatedMinor: state.unallocatedMinor,
    canUse: state.unallocatedMinor > 0 && listOpenDocumentsForCredit(sqlite, side, state.partyId, state.currencyCode).length > 0,
    ...getCreditActivity(businessId, userId, side, kind, sourceId),
  };
}

export function getNoteCreditPanelData(businessId: string, userId: string, side: PartySide, noteId: string) {
  return getCreditPanelData(businessId, userId, side, "note", noteId);
}

/** What the windows "Use on an invoice" and "Refund" choose from; asked for when one opens. */
export function getUnusedMoneyOptions(businessId: string, userId: string, side: PartySide, of: UnusedMoneyOf) {
  assertMutationPermission(businessId, userId, sideSql[side].module, "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const credits = unusedOf(sqlite, side, of);
  const first = credits[0];
  return {
    unusedMinor: credits.reduce((sum, credit) => sum + credit.unallocatedMinor, 0),
    /** A refund can't be dated before the money it pays back. */
    earliestDate: credits.reduce((latest, credit) => (credit.date > latest ? credit.date : latest), ""),
    documents: listOpenDocumentsForCredit(sqlite, side, of.partyId, of.currencyCode),
    ...(first ? refundAccounts(sqlite, side, first.kind, first.sourceId, of.currencyCode) : { bankAccounts: [], startAccountId: "" }),
  };
}
export type UnusedMoneyOptions = ReturnType<typeof getUnusedMoneyOptions>;

/** Open posted documents of a party in one currency, for the apply-credit picker. */
export function listOpenDocumentsForCredit(sqlite: Database.Database, side: PartySide, partyId: string, currencyCode: string) {
  const t = sideSql[side];
  const settled = (["payment", "note"] as const).map((kind) => {
    const s = sourceSql(side, kind);
    return `COALESCE((SELECT SUM(${s.allocationForeignExpr}) FROM ${s.allocationTable} a INNER JOIN ${s.table} n ON n.id = a.${s.allocationColumn} AND n.document_status = 'posted' WHERE a.${t.allocationDocumentColumn} = d.id), 0)`;
  });
  return sqlite.prepare(`
    SELECT * FROM (
      SELECT d.id, d.${t.documentNumberColumn} AS number, d.invoice_date AS date, d.total_minor - ${settled.join(" - ")} AS openMinor
      FROM ${t.documentTable} d WHERE d.${t.partyColumn} = ? AND d.currency_code = ? AND d.document_status = 'posted'
    ) WHERE openMinor > 0 ORDER BY date, number
  `).all(partyId, currencyCode) as OpenDocument[];
}

type OpenDocument = { id: string; number: string; date: string; openMinor: number };

/** A party's unused money, for the Credits tab of its page: each receipt, payment or note with what is left of it, and the sum per currency. The base amount is what the ledger has. */
export function getPartyCreditOverview(businessId: string, userId: string, side: PartySide, partyId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const sources = listPartyCredits(businessId, userId, side, partyId);
  const lines = [...Map.groupBy(sources, (source) => source.currencyCode)].map(([currencyCode, own]) => ({
    currencyCode,
    minorUnit: getCurrency(sqlite, currencyCode, false).minor_unit,
    unusedMinor: own.reduce((sum, source) => sum + source.unallocatedMinor, 0),
    from: own.map((source) => ({ number: source.number, path: creditSourcePath(side, source.kind, source.sourceId) })),
    canUse: listOpenDocumentsForCredit(sqlite, side, partyId, currencyCode).length > 0,
  }));
  const credits = sources.map(({ kind, sourceId, number, date, currencyCode, totalMinor, allocatedMinor, refundedMinor, unallocatedMinor }) => {
    const { minorUnit, canUse } = lines.find((line) => line.currencyCode === currencyCode)!;
    return { kind, sourceId, number, date, currencyCode, minorUnit, totalMinor, allocatedMinor, refundedMinor, unallocatedMinor, canUse, path: creditSourcePath(side, kind, sourceId) };
  });
  return { lines, sources, credits, totalBaseMinor: sources.reduce((sum, source) => sum + source.unallocatedBaseMinor, 0) };
}

/**
 * The accounts a refund in this currency can go through, and the one it starts
 * with: where the money came in (of a note, the last receipt on its invoice).
 */
export function refundAccounts(sqlite: Database.Database, side: PartySide, kind: CreditSourceKind, sourceId: string, currencyCode: string, accounts = moneyAccounts(sqlite)) {
  const t = sideSql[side];
  const s = sourceSql(side, "payment");
  const from = sqlite.prepare(kind === "payment" ? `SELECT bank_account_id FROM ${s.table} WHERE id = ?` : `
    SELECT p.bank_account_id FROM ${sourceSql(side, "note").table} n INNER JOIN ${s.allocationTable} a ON a.${t.allocationDocumentColumn} = n.${t.noteSourceColumn}
    INNER JOIN ${s.table} p ON p.id = a.${s.allocationColumn} AND p.document_status = 'posted' WHERE n.id = ? ORDER BY p.date DESC, p.rowid DESC LIMIT 1
  `).pluck().get(sourceId) as string | undefined;
  const fitting = accounts.filter((account) => takesCurrency(account, currencyCode));
  return {
    bankAccounts: fitting.map((account) => ({ id: account.ledgerId, name: account.currencyCode ? `${account.name} · ${account.currencyCode}` : account.name })),
    startAccountId: startingAccount(sqlite, side === "customer" ? "customer_refund" : "supplier_refund", { from, currencyCode, accounts: fitting })?.ledgerId ?? "",
  };
}

/** Journal source types written when credit is applied or taken off again; a refund's own journals open its page. */
export const CREDIT_JOURNAL_SOURCE_TYPES = [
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

/** The page of a receipt, payment, credit note or debit note, under the business. */
export const creditSourcePath = (side: PartySide, kind: CreditSourceKind, id: string) => `${sourcePaths[side][kind]}/${id}`;

/**
 * The document behind a credit-application or allocation-removal journal (a receipt, payment, credit note or debit note), as a path under the
 * business; null when it cannot be found. Allocations may have been removed
 * since, so the removal log is searched too.
 */
export function resolveCreditJournalSource(businessId: string, userId: string, sourceType: string, sourceId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const type = sourceType.replace(/_void$/, "");
  const path = (side: PartySide, kind: CreditSourceKind, id: string | null | undefined) =>
    id ? { side, path: creditSourcePath(side, kind, id) } : null;
  const one = <T,>(query: string, ...params: unknown[]) => sqlite.prepare(query).get(...params) as T | undefined;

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

import "server-only";

import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso, moneyText } from "@/core/format";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { REFUND_OR_CANCEL } from "@/lib/undo-words";
import { amountOff, goodsBack, hasSeveralRates } from "@/modules/accounting/calculations/note-part";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { getCurrency } from "@/modules/currency/currency";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { carryHeaderFields, carryLineFields } from "@/modules/custom-fields/carry-custom-fields";
import { saveDebitNote } from "@/modules/debit-notes/debit-note-service";
import type { DebitNoteInput } from "@/modules/debit-notes/debit-note-input";
import { draftNoteOn } from "@/modules/documents/engine/invoice-notes";
import { noteStart, restUnclear, type NoteStart } from "@/modules/documents/engine/note-rest";
import { saveCreditNote } from "@/modules/sales-credit-notes/credit-note-service";
import { closedRestsOn } from "@/modules/settlement/closed-rest-service";
import { getCreditState } from "@/modules/settlement/credit-sources";
import { applyPartyCredit, createRefund, listOpenDocumentsForCredit, refundAccounts } from "@/modules/settlement/party-credit-service";
import { type CancelOutcome, cancelDay, checkedCancelDay, cancelOrCorrectInvoice, getCancelPlan, loadInvoice, noteObstacle, SIDES, type CancelPlan, type CancelWay, type FreedMoney, type InvoiceRow, type InvoiceSide } from "./cancel-or-correct";

/**
 * "Refund or cancel" on a posted sales or purchase invoice: one window that
 * asks what happened, and one step that does it.
 *
 *  - cancelled: it is voided or credited in full (cancel-or-correct.ts).
 *  - goods: a credit (debit) note for the pieces that came back.
 *  - price: a credit (debit) note for an amount, VAT included.
 *  - wrong: cancelled, with a copy to correct; the money moves to the copy
 *    when that is posted (settlement/copy-credit.ts).
 *
 * What was paid and is unused afterwards stays unused, goes on another open
 * invoice or is paid back, in the same transaction: a note is never made
 * without what was asked for with it.
 */

type Sqlite = Database.Database;

export type RefundAnswer = "cancelled" | "goods" | "price" | "wrong";
export type RefundOrCancelPlan = CancelPlan & {
  /** Of goods and a lower price: when the note counts. */
  partDay: NonNullable<CancelOutcome["day"]>;
  /** A note for a part of it; null when notes cancelled it already. */
  part: {
    blocked: { message: string; links?: { number: string; path: string }[] } | null;
    start: NoteStart;
    startKey: string;
    description: string;
    taxCodes: { id: string; name: string; rateBasisPoints: number; vatCategory: string | null }[];
    calculationVersion: number;
    /** Still to pay on it: a note takes that off first. */
    openMinor: number;
    /** Closed as not worth chasing: no money that could be given back. */
    neverPaidMinor: number;
  } | null;
  money: {
    partyName: string;
    currencyCode: string;
    minorUnit: number;
    documents: { id: string; number: string; openMinor: number }[];
    bankAccounts: { id: string; name: string }[];
    startAccountId: string;
    /** The day of the note; no refund before it. */
    date: string;
  };
};

export type MoneyChoice = { to: "keep" } | { to: "use"; documentId: string } | { to: "refund"; date: string; bankAccountId: string };
export type RefundOrCancelInput = {
  answer: RefundAnswer;
  /** Of cancelled and wrong: what the person confirmed. */
  way: CancelWay;
  /** Of goods: the pieces of each line. */
  quantities: string[];
  /** Of price, and of goods when only amounts are left: one amount, or one for each line (`amountOff`). */
  amounts: string[];
  startKey: string;
  reason: string;
  reference: string;
  /** What the window showed: the note, and what is unused after it. */
  noteMinor: number;
  freedMinor: number;
  money: MoneyChoice;
  /** When it counts; left out: its own day for a void, today for a note. */
  day?: string;
};

const partySide = (side: InvoiceSide) => SIDES[side].party;
const keyOf = (start: NoteStart) => createHash("sha256").update(JSON.stringify([start.lines, start.documentDiscountValue])).digest("hex").slice(0, 16);
const latest = (...dates: string[]) => dates.reduce((a, b) => (a > b ? a : b));

function openOn(sqlite: Sqlite, side: InvoiceSide, invoice: InvoiceRow) {
  const { waiting, notes } = SIDES[side];
  const paid = sqlite.prepare(`SELECT COALESCE(SUM(COALESCE(a.foreign_amount_allocated, a.amount_minor)), 0) FROM ${waiting.allocations} a INNER JOIN ${waiting.payments} p ON p.id = a.${waiting.payment} AND p.document_status = 'posted' WHERE a.${waiting.invoice} = ?`).pluck().get(invoice.id) as number;
  const [table, column, source] = side === "sales" ? ["sales_credit_note_allocations", "credit_note_id", "sales_invoice_id"] : ["debit_note_allocations", "debit_note_id", "purchase_invoice_id"];
  const noted = sqlite.prepare(`SELECT COALESCE(SUM(a.amount_minor), 0) FROM ${table} a INNER JOIN ${notes.notes} n ON n.id = a.${column} AND n.document_status = 'posted' WHERE a.${source} = ?`).pluck().get(invoice.id) as number;
  return Math.max(0, invoice.totalMinor - paid - noted);
}

const headerOf = (sqlite: Sqlite, side: InvoiceSide, invoiceId: string) => {
  const { order } = SIDES[side].fulfilment;
  return sqlite.prepare(`SELECT i.calculation_version AS version, i.project_id AS projectId, i.exchange_rate_to_base AS rate, p.name AS partyName,
      ${side === "sales" ? "i.reference, i.supply_emirate" : "NULLIF(i.supplier_invoice_number, '') AS reference, NULL"} AS emirate
    FROM ${order.invoices} i INNER JOIN ${side === "sales" ? "customers" : "suppliers"} p ON p.id = i.${partySide(side)}_id WHERE i.id = ?`)
    .get(invoiceId) as { version: number; projectId: string | null; rate: string; partyName: string; reference: string | null; emirate: string | null };
};

/** The tax codes on what is left, inactive ones too. */
function taxCodesOf(businessId: string, userId: string, start: NoteStart) {
  const ids = start.lines.map((line) => line.taxCodeId);
  return getActiveTaxCodes(businessId, userId, ids).filter((code) => ids.includes(code.id)).map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory }));
}

/** Why no note for a part of it can be made here, or null. */
function partObstacle(businessId: string, userId: string, sqlite: Sqlite, side: InvoiceSide, invoice: InvoiceRow) {
  const { notes, note } = SIDES[side];
  const draft = draftNoteOn(sqlite, notes, invoice.id);
  if (draft) return { message: draft.message, links: [draft.link] };
  const obstacle = noteObstacle(businessId, userId, sqlite, side, invoice, true);
  if (obstacle) return { message: obstacle.message };
  return noteStart(sqlite, notes, invoice.id).lines.every((line) => line.accountId) ? null : { message: `Make a new ${note} and choose its accounts.` };
}

/** What the window offers for this posted invoice. */
export function getRefundOrCancelPlan(businessId: string, userId: string, side: InvoiceSide, invoiceId: string): RefundOrCancelPlan {
  const cancel = getCancelPlan(businessId, userId, side, invoiceId);
  const { sqlite } = getBusinessDb(businessId, userId);
  const invoice = loadInvoice(sqlite, side, invoiceId);
  const header = headerOf(sqlite, side, invoiceId);
  const party = partySide(side);
  const live = invoice.status === "posted" && invoice.notedMinor < invoice.totalMinor;
  const start = live ? noteStart(sqlite, SIDES[side].notes, invoiceId) : null;
  // A refund starts at the account the money of this invoice came in through.
  const { waiting } = SIDES[side];
  const paidThrough = sqlite.prepare(`SELECT p.id FROM ${waiting.allocations} a INNER JOIN ${waiting.payments} p ON p.id = a.${waiting.payment} AND p.document_status = 'posted' WHERE a.${waiting.invoice} = ? ORDER BY p.date DESC, p.rowid DESC LIMIT 1`).pluck().get(invoiceId) as string | undefined;
  return {
    ...cancel,
    part: start && {
      blocked: partObstacle(businessId, userId, sqlite, side, invoice),
      start,
      startKey: keyOf(start),
      description: header.reference && side === "purchases" ? header.reference : invoice.number,
      taxCodes: taxCodesOf(businessId, userId, start),
      calculationVersion: header.version === 1 ? 1 : 2,
      openMinor: openOn(sqlite, side, invoice),
      neverPaidMinor: closedRestsOn(sqlite, party, invoiceId).reduce((sum, rest) => sum + (rest.as === "write_off" ? rest.minor : 0), 0),
    },
    money: {
      partyName: header.partyName,
      currencyCode: invoice.currencyCode,
      minorUnit: getCurrency(sqlite, invoice.currencyCode, false).minor_unit,
      documents: live ? listOpenDocumentsForCredit(sqlite, party, invoice.partyId, invoice.currencyCode).filter((row) => row.id !== invoiceId).map(({ id, number, openMinor }) => ({ id, number, openMinor })) : [],
      ...refundAccounts(sqlite, party, "payment", paidThrough ?? "", invoice.currencyCode),
      date: latest(getBusinessTodayIso(), invoice.invoiceDate),
    },
    partDay: cancelDay(sqlite, side, invoice, "note"),
  };
}

/** What the lines of a note for goods or a lower price are; the window and the server work it out alike. */
export const PART_WORDS = { goods: "Goods returned", price: "Price lowered" } as const;

type PartInput = Pick<RefundOrCancelInput, "quantities" | "amounts" | "reason" | "reference" | "day"> & { answer: "goods" | "price"; /** What the window was opened on; left out when nothing was shown. */ startKey?: string };

function postPartNote(businessId: string, userId: string, sqlite: Sqlite, side: InvoiceSide, invoice: InvoiceRow, input: PartInput, words: string = PART_WORDS[input.answer]): string {
  const { notes, note } = SIDES[side];
  const obstacle = partObstacle(businessId, userId, sqlite, side, invoice);
  if (obstacle) throw new Error(obstacle.message);
  const start = noteStart(sqlite, notes, invoice.id);
  if (!start.complete) throw new Error(restUnclear(note));
  if (input.startKey !== undefined && keyOf(start) !== input.startKey) throw changed(invoice);
  const header = headerOf(sqlite, side, invoice.id);
  const minorUnit = getCurrency(sqlite, invoice.currencyCode, false).minor_unit;
  const part = input.answer === "goods" && start.inPieces ? goodsBack(start, input.quantities, minorUnit) : amountOff(start, input.amounts, minorUnit, `${words}, ${side === "purchases" ? header.reference ?? invoice.number : invoice.number}`, { taxCodes: taxCodesOf(businessId, userId, start), calculationVersion: header.version === 1 ? 1 : 2 });
  if (!part.lines.length) throw new Error(input.answer === "goods" ? "Enter what came back." : "Amount must be greater than zero.");
  const today = checkedCancelDay(sqlite, side, invoice, input.day) ?? getBusinessTodayIso();
  const shared = {
    currencyCode: invoice.currencyCode, exchangeRateToBase: header.rate, exchangeRateDate: invoice.exchangeRateDate, exchangeRateSource: invoice.exchangeRateSource,
    projectId: header.projectId ?? "", amountsIncludeTax: part.amountsIncludeTax, documentDiscountType: part.documentDiscountType, documentDiscountValue: part.documentDiscountValue,
    // Never before the invoice it takes from.
    date: latest(today, invoice.invoiceDate), taxDate: latest(today, invoice.taxDate),
  };
  if (side === "sales") {
    const id = saveCreditNote(businessId, userId, {
      ...shared, exchangeRateSource: invoice.exchangeRateSource as "Base", customerId: invoice.partyId, sourceInvoiceId: invoice.id, supplyEmirate: (header.emirate ?? "") as "",
      reference: header.reference ?? "", reason: input.reason, einvoiceReasonCode: input.answer === "goods" ? "DL8.61.1.D" : "DL8.61.1.C",
      lines: carryLineFields(businessId, userId, "sales_credit_note_line", part.lines).map(({ accountId, ...line }) => ({ ...line, salesAccountId: accountId })),
    }, "post");
    carryHeaderFields(businessId, userId, { documentType: "sales-credit-note", documentId: id }, [{ documentType: "sales-invoice", documentId: invoice.id }]);
    return id;
  }
  const id = saveDebitNote(businessId, userId, {
    ...shared, supplierId: invoice.partyId, purchaseInvoiceId: invoice.id, reference: input.reference,
    lines: carryLineFields(businessId, userId, "debit_note_line", part.lines).map(({ accountId, ...line }) => ({ ...line, expenseAccountId: accountId })),
  } as DebitNoteInput, "post");
  carryHeaderFields(businessId, userId, { documentType: "debit-note", documentId: id }, [{ documentType: "purchase-invoice", documentId: invoice.id }]);
  // Printed on the note: it has no reason of its own, as a credit note has.
  if (input.reason) sqlite.prepare("UPDATE debit_notes SET notes = ? WHERE id = ?").run(input.reason, id);
  return id;
}

/** A debit note over an amount, VAT included, for money a supplier sent back on a paid bill (settlement/supplier-receipt-service.ts). */
export function postAmountOffBill(businessId: string, userId: string, sqlite: Sqlite, billId: string, amount: string): string {
  assertMutationPermission(businessId, userId, "purchases", "post");
  const bill = loadInvoice(sqlite, "purchases", billId);
  if (bill.status !== "posted") throw new Error("Choose a posted purchase invoice.");
  if (openOn(sqlite, "purchases", bill) > 0) throw new Error(`${bill.number} isn't paid in full, so nothing of it can come back. Choose another.`);
  if (hasSeveralRates(noteStart(sqlite, SIDES.purchases.notes, billId).lines)) throw new Error(`${bill.number} has more than one VAT rate. Use ${REFUND_OR_CANCEL} on it.`);
  return postPartNote(businessId, userId, sqlite, "purchases", bill, { answer: "price", quantities: [], amounts: [amount], reason: "", reference: "" }, "Money back");
}

const changed = (invoice: InvoiceRow) => new Error(`${invoice.number} has changed since this window was opened. Close it and try again.`);

export type RefundOrCancelResult = {
  noteId: string | null;
  copyId: string | null;
  refund: { id: string; number: string; documentStatus: string; amountText: string } | null;
  used: { number: string; amountText: string } | null;
};

/** Does what the window says, all of it or nothing. */
export function refundOrCancelInvoice(businessId: string, userId: string, side: InvoiceSide, invoiceId: string, input: RefundOrCancelInput): RefundOrCancelResult {
  const { module, notes } = SIDES[side];
  const { sqlite } = getBusinessDb(businessId, userId);
  const party = partySide(side);
  assertMutationPermission(businessId, userId, module, "view");
  return sqlite.transaction(() => {
    const invoice = loadInvoice(sqlite, side, invoiceId);
    const result: RefundOrCancelResult = { noteId: null, copyId: null, refund: null, used: null };
    let freed: FreedMoney[] = [];
    if (input.answer === "goods" || input.answer === "price") {
      assertMutationPermission(businessId, userId, module, "post");
      result.noteId = postPartNote(businessId, userId, sqlite, side, invoice, { ...input, answer: input.answer });
      const { total } = sqlite.prepare(`SELECT total_minor AS total FROM ${notes.notes} WHERE id = ?`).get(result.noteId) as { total: number };
      if (total !== input.noteMinor) throw changed(invoice);
    } else {
      const done = cancelOrCorrectInvoice(businessId, userId, side, invoiceId, { choice: input.answer === "wrong" ? "copy" : "cancel", way: input.way, reason: input.reason, reference: input.reference, day: input.day });
      Object.assign(result, { noteId: done.noteId, copyId: done.copyId });
      freed = done.freed;
    }
    if (result.copyId || input.money.to === "keep") return result;
    if (result.noteId) freed = [{ kind: "note", sourceId: result.noteId, amountMinor: getCreditState(sqlite, party, "note", result.noteId)!.unallocatedMinor }];
    // Another amount than was agreed to is not paid out.
    if (freed.reduce((sum, row) => sum + row.amountMinor, 0) !== input.freedMinor) throw changed(invoice);
    return { ...result, ...moveFreed(businessId, userId, sqlite, side, invoice, freed.filter((row) => row.amountMinor > 0), input.money) };
  }).immediate();
}

function moveFreed(businessId: string, userId: string, sqlite: Sqlite, side: InvoiceSide, invoice: InvoiceRow, freed: FreedMoney[], money: Exclude<MoneyChoice, { to: "keep" }>): Pick<RefundOrCancelResult, "refund" | "used"> {
  const party = partySide(side);
  const minorUnit = getCurrency(sqlite, invoice.currencyCode, false).minor_unit;
  const text = (minor: number) => moneyText(minor, invoice.currencyCode, minorUnit);
  if (!freed.length) return { refund: null, used: null };
  if (money.to === "refund") {
    const refund = createRefund(businessId, userId, party, {
      partyId: invoice.partyId, currencyCode: invoice.currencyCode, date: money.date, bankAccountId: money.bankAccountId,
      lines: freed.map((row) => ({ sourceKind: row.kind, sourceId: row.sourceId, amount: minorToCurrencyInput(row.amountMinor, minorUnit) })),
    });
    return { refund: { id: refund.id, number: refund.refundNumber, documentStatus: refund.documentStatus, amountText: text(freed.reduce((sum, row) => sum + row.amountMinor, 0)) }, used: null };
  }
  const target = listOpenDocumentsForCredit(sqlite, party, invoice.partyId, invoice.currencyCode).find((row) => row.id === money.documentId);
  if (!target) throw new Error("Nothing is due any more on the invoice you chose. Choose another.");
  let dueMinor = target.openMinor;
  for (const row of freed) {
    const minor = Math.min(dueMinor, row.amountMinor);
    if (minor <= 0) break;
    applyPartyCredit(businessId, userId, party, { sourceKind: row.kind, sourceId: row.sourceId, documentId: target.id, amount: minorToCurrencyInput(minor, minorUnit) });
    dueMinor -= minor;
  }
  return { refund: null, used: { number: target.number, amountText: text(target.openMinor - dueMinor) } };
}

import { isDateOnly } from "@/core/dates";
import { earliestInvoiceVoid } from "@/modules/accounting/services/void-day-service";
import { shortList } from "@/lib/and-list";
import type { DocumentLink } from "@/lib/document-links";
import { NO_LONGER_COUNTS } from "@/lib/undo-words";
import { noteVoidLock } from "@/modules/documents/engine/note-edit-lock";
import { noteStart, restUnclear } from "@/modules/documents/engine/note-rest";
import "server-only";

import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { formatDate, getBusinessTodayIso, moneyText } from "@/core/format";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { hasActionPermission } from "@/core/permissions/permissions";
import { assertDateNotLocked, isDateLocked } from "@/modules/accounting/services/financial-lock-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { evaluateApprovalRequirement } from "@/modules/approvals/approval-policy";
import { copyDocumentAttachmentsInTransaction, removeStoredFiles } from "@/modules/attachments/document-attachment-service";
import { handChequesToCopy, openChequesOf } from "@/modules/banking/invoice-cheques";
import { getBaseCurrency, getCurrency } from "@/modules/currency/currency";
import { copyCustomFieldValuesInTransaction } from "@/modules/custom-fields/custom-field-service";
import { cancelPurchaseInvoiceWithDebitNote, voidDebitNote } from "@/modules/debit-notes/debit-note-service";
import { copyDocumentTemplate } from "@/modules/document-templates/template-service";
import { deliveryVoidBlock, deliveryWords, logDeliveries, moveDeliveriesToInvoice, type Delivery } from "@/modules/documents/engine/invoice-deliveries";
import { debitNoteStockBlock, draftNoteOn, listInvoiceNotes, liveCopyOf, notesCancelling, notesOnInvoice, PURCHASE_NOTES, SALES_NOTES, type InvoiceNote } from "@/modules/documents/engine/invoice-notes";
import { assertQuoteLinkable } from "@/modules/documents/engine/document-sql";
import { PURCHASE_FULFILMENT, SALES_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import { sourceLockReason } from "@/modules/documents/source-mutability";
import { eInvoicingAllowedForAccount } from "@/modules/einvoicing/account-module";
import { billDatesOpen, duplicatePurchaseInvoice, paidForPurchaseInvoice, voidPurchaseInvoice } from "@/modules/purchase-invoices/purchase-invoice-service";
import { cancelInvoiceWithCreditNote } from "@/modules/sales-credit-notes/credit-note-service";
import { allocatedForInvoice, duplicateInvoice, voidInvoice, wasEmailed } from "@/modules/sales-invoices/invoice-service";
import { closedRestsOn, restElsewhere, restInClosedMonth, takeBackClosedRests } from "@/modules/settlement/closed-rest-service";
import { getCreditState, noteCreditUses } from "@/modules/settlement/credit-sources";
import { removeCreditAllocation } from "@/modules/settlement/party-credit-service";
import { supplierPaymentConfig } from "@/modules/supplier-payments/supplier-payment-service";
import { assertVatDateUnlocked, assertVatSourceUnlocked, overdueVatReturn } from "@/modules/tax/tax-lock-service";

/**
 * Cancelling a posted sales or purchase invoice, with or without a corrected
 * copy: the window "Cancel" (components/documents/cancel-invoice-dialog.tsx).
 * A part of an invoice is an ordinary credit (debit) note instead.
 *
 *  - It is voided, or cancelled by a credit (debit) note for its full amount.
 *    A sales invoice the customer has is corrected by a credit note (UAE VAT
 *    law), so the person is asked when both ways are open. A void needs an open
 *    period and VAT return, no e-invoice sent, nothing paid and no stock
 *    delivered from it.
 *  - An invoice of which notes took a part off already: the rest is credited.
 *  - A bill is voided while its period and VAT return are open; what was paid
 *    on it comes off first and stays as supplier credit, and its debit notes,
 *    our own papers, are voided with it. After that a debit note for the rest
 *    takes its place, but not for stock: it doesn't take goods off the
 *    inventory account.
 *  - The copy and the original are never both in the books of one month: a
 *    voided bill's copy keeps the bill's dates while those are open, and the
 *    bill is reversed on them, as an edit would do. Any other copy is dated
 *    today, like the void or the note that cancels its original.
 *  - A corrected copy is a draft with a new number that points at the invoice
 *    it replaces and takes over its order, deliveries, cheques not paid yet,
 *    custom fields and template, and a bill's own number and files too. An invoice that notes
 *    cancelled already can still get one.
 *
 * The plan is what the dialog shows; the command works it out again and runs
 * all steps in one transaction, so if one fails nothing changes.
 */

type Sqlite = Database.Database;

export const SIDES = {
  sales: {
    fulfilment: SALES_FULFILMENT, notes: SALES_NOTES, module: "sales", source: "sales_invoice", template: "sales-invoice",
    invoice: "sales invoice", party: "customer", note: "credit note", another: "another invoice",
    waiting: { payments: "receipts", number: "receipt_number", allocations: "receipt_allocations", payment: "receipt_id", invoice: "sales_invoice_id", label: "Receipt" },
  },
  purchases: {
    fulfilment: PURCHASE_FULFILMENT, notes: PURCHASE_NOTES, module: "purchases", source: "purchase_invoice", template: "purchase-invoice",
    invoice: "purchase invoice", party: "supplier", note: "debit note", another: "another purchase invoice",
    waiting: { payments: "supplier_payments", number: "payment_number", allocations: "supplier_payment_allocations", payment: "payment_id", invoice: "purchase_invoice_id", label: "Payment" },
  },
} as const;

export type InvoiceSide = keyof typeof SIDES;
export type CancelChoice = "cancel" | "copy";
/** `none`: notes cancelled it already, only the copy is made. */
export type CancelWay = "void" | "note" | "none";

export type CancelOutcome = {
  choice: CancelChoice;
  way: CancelWay;
  /** What will happen, in the order it is read. */
  lines: string[];
  /** Why it can't be confirmed and what to do first, or null. */
  blocked: string | null;
  /** What was paid on it and is unused afterwards. */
  freedMinor?: number;
  /** Of a cancellation: when it counts, and between which days that can be. */
  day?: { day: string; earliest: string; latest: string };
  /** The documents the sentences name. */
  links?: DocumentLink[];
  reasonRequired: boolean;
};

export type CancelPlan = {
  /** Both ways are open, so the person says whether the customer has the invoice; `yes`: what is chosen at first. */
  question: { yes: boolean } | null;
  outcomes: CancelOutcome[];
};

export type InvoiceRow = {
  /** What notes took off it already. */
  notes: InvoiceNote[]; notedMinor: number;
  id: string; number: string; status: string; currencyCode: string; totalMinor: number; baseTotalMinor: number;
  invoiceDate: string; taxDate: string; orderId: string | null; orderOpen: number; quoteId: string | null; partyId: string;
  replacesId: string | null; exchangeRateDate: string; exchangeRateSource: string;
};

export function loadInvoice(sqlite: Sqlite, side: InvoiceSide, invoiceId: string): InvoiceRow {
  const { fulfilment, notes, invoice } = SIDES[side];
  const o = fulfilment.order;
  const row = sqlite.prepare(`SELECT si.id, si.${o.invoiceNumber} AS number, si.document_status AS status, si.currency_code AS currencyCode, si.total_minor AS totalMinor,
      si.base_total_minor AS baseTotalMinor, si.invoice_date AS invoiceDate, si.tax_date AS taxDate, si.${o.invoiceOrder} AS orderId,
      COALESCE(o.${o.orderStatus} IN ('${o.open}', '${o.done}'), 0) AS orderOpen, ${o.quoteColumn ? `si.${o.quoteColumn}` : "NULL"} AS quoteId, si.${notes.party}_id AS partyId,
      si.${o.replaces} AS replacesId, si.exchange_rate_date AS exchangeRateDate, si.exchange_rate_source AS exchangeRateSource
    FROM ${o.invoices} si LEFT JOIN ${o.orders} o ON o.id = si.${o.invoiceOrder} WHERE si.id = ?`).get(invoiceId) as Omit<InvoiceRow, "notes" | "notedMinor"> | undefined;
  if (!row) throw new Error(`This ${invoice} was not found.`);
  const posted = listInvoiceNotes(sqlite, notes, invoiceId).filter((note) => note.issued && note.status === "posted");
  return { ...row, notes: posted, notedMinor: posted.reduce((sum, note) => sum + note.totalMinor, 0) };
}

type InvoiceLink = { id: string; number: string };
export type CorrectionLinks = { /** Why this one was voided. */ reason: string | null; replaces: (InvoiceLink & { reason: string | null }) | null; replacedBy: InvoiceLink | null };

/** Why this invoice was voided, its corrected copy, and the invoice it replaces with why that one was voided, for the page. */
export function getCorrectionLinks(businessId: string, userId: string, side: InvoiceSide, invoiceId: string): CorrectionLinks {
  const { sqlite } = getBusinessDb(businessId, userId);
  const o = SIDES[side].fulfilment.order;
  const own = sqlite.prepare(`SELECT void_reason AS reason, ${o.replaces} AS replacesId FROM ${o.invoices} WHERE id = ?`).get(invoiceId) as { reason: string | null; replacesId: string | null } | undefined;
  const replaces = own?.replacesId
    ? (sqlite.prepare(`SELECT id, ${o.invoiceNumber} AS number, void_reason AS reason FROM ${o.invoices} WHERE id = ?`).get(own.replacesId) as CorrectionLinks["replaces"])
    : undefined;
  const copy = liveCopyOf(sqlite, o, invoiceId);
  return { reason: own?.reason ?? null, replaces: replaces ?? null, replacedBy: copy ?? null };
}

/** Where the money of an invoice that notes cancelled went: "AED 3,000.00 paid back on 29 Dec 2026 (PAY-0001)", "AED 352.50 unused". */
export function moneyAfterCancelling(businessId: string, userId: string, side: InvoiceSide, invoiceId: string, notes: readonly { id: string }[]): { text: string; links: DocumentLink[] }[] {
  const { sqlite } = getBusinessDb(businessId, userId);
  const party = SIDES[side].party;
  return notes.flatMap((note) => {
    const state = getCreditState(sqlite, party, "note", note.id);
    if (!state) return [];
    const money = (minor: number) => moneyText(minor, state.currencyCode, getCurrency(sqlite, state.currencyCode).minor_unit);
    return [
      ...noteCreditUses(sqlite, party, note.id, invoiceId).map((use) => ({ text: use.kind === "refund" ? `${money(use.amountMinor)} paid back on ${formatDate(use.date)} (${use.link.number})` : `${money(use.amountMinor)} used on ${use.link.number}`, links: [use.link] })),
      ...(state.unallocatedMinor > 0 ? [{ text: `${money(state.unallocatedMinor)} unused`, links: [] }] : []),
    ];
  });
}

const fails = (check: () => void) => failure(check) !== null;
function failure(check: () => void): string | null {
  try {
    check();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const noteLinks = (side: InvoiceSide, notes: readonly { id: string; number: string }[]): { links?: DocumentLink[] } =>
  notes.length ? { links: notes.map((note) => ({ number: note.number, path: `${side === "sales" ? "sales/credit-notes" : "purchases/debit-notes"}/${note.id}` })) } : {};

const noRight = (what: string) => `You don't have the right to ${what}. Ask someone who does.`;

/**
 * Why the invoice can't be voided: `because` ends "It can't be voided,
 * because …". `stop`: a note is no way round it, this must be solved first.
 */
function voidObstacle(businessId: string, userId: string, sqlite: Sqlite, side: InvoiceSide, invoice: InvoiceRow, settledMinor: number): { because: string; stop?: string } | null {
  const { source, module, fulfilment } = SIDES[side];
  const may = (action: "delete" | "post") => hasActionPermission(businessId, userId, module, action);
  const stock = deliveryVoidBlock(sqlite, fulfilment, invoice.id);
  if (side === "purchases") {
    if (stock) return { because: "its goods are in stock", stop: stock.message };
    for (const note of invoice.notes) {
      const { taxDate } = sqlite.prepare("SELECT tax_date AS taxDate FROM debit_notes WHERE id = ?").get(note.id) as { taxDate: string };
      const held = noteVoidLock(sqlite, PURCHASE_NOTES, { id: note.id, number: note.number, documentStatus: note.status, date: note.date, taxDate, invoiceId: invoice.id, currencyCode: invoice.currencyCode }, true);
      if (held) return { because: held.because };
    }
  } else {
    if (invoice.notes.length) return { because: `credit note${invoice.notes.length > 1 ? "s" : ""} ${shortList(invoice.notes.map((note) => note.number))} ${invoice.notes.length > 1 ? "are" : "is"} issued against it` };
    if (settledMinor > 0) return { because: "receipts or credit are applied to it" };
    if (sourceLockReason(sqlite, "sales_invoice", invoice.id, "void", businessId)) {
      const status = sqlite.prepare("SELECT status FROM einvoice_documents WHERE source_type = 'sales_invoice' AND source_id = ?").pluck().get(invoice.id);
      return { because: status === "Held" ? "its e-invoice is on hold" : status === "Failed" ? "its e-invoice may have been sent" : "its e-invoice was sent" };
    }
    if (stock) return { because: `${stock.reason.charAt(0).toLowerCase()}${stock.reason.slice(1, -1)}` };
  }
  if (isDateLocked(sqlite, invoice.invoiceDate)) return { because: "it is in a closed period" };
  if (fails(() => assertVatSourceUnlocked(sqlite, source, invoice.id, invoice.taxDate))) return { because: "its VAT return is finalized" };
  const due = side === "sales" ? overdueVatReturn(sqlite, invoice.taxDate, getBusinessTodayIso()) : null;
  if (due) return { because: `its VAT return ${due.name} was due on ${formatDate(due.dueDate)} and is probably filed` };
  if (!may("delete")) return { because: "you don't have the right to cancel it", ...(side === "purchases" ? { stop: noRight("cancel purchase invoices") } : {}) };
  if (side === "purchases" && settledMinor > 0 && !may("post")) return { because: "payments or credit are applied to it", stop: noRight("take payments off a purchase invoice") };
  return null;
}

/**
 * Why a note for what is left can't cancel the invoice, or null. `person`: it
 * is this person who may not. `part`: of a note for a part of it, which may
 * have stock items on it and is weighed for approval when it is saved.
 */
export function noteObstacle(businessId: string, userId: string, sqlite: Sqlite, side: InvoiceSide, invoice: InvoiceRow, part = false): { message: string; person?: boolean } | null {
  const { source, module, note, invoice: label, fulfilment } = SIDES[side];
  const later = (date: string) => (date > getBusinessTodayIso() ? date : getBusinessTodayIso());
  const o = fulfilment.order;
  if (invoice.totalMinor <= 0) return { message: `Its total is zero, so there is nothing for a ${note} to take off.` };
  const stock = !part && side === "purchases" && debitNoteStockBlock(sqlite, invoice.id);
  if (stock) return { message: stock };
  const closed = failure(() => assertDateNotLocked(sqlite, later(invoice.invoiceDate), side === "sales" ? "Credit notes" : "Debit notes"));
  if (closed) return { message: closed };
  const taxCodes = sqlite.prepare(`SELECT DISTINCT tax_code_id FROM ${o.invoiceLines} WHERE ${o.invoiceLineInvoice} = ?`).pluck().all(invoice.id) as string[];
  const vatClosed = failure(() => assertVatDateUnlocked(sqlite, later(invoice.taxDate), taxCodes));
  if (vatClosed) return { message: vatClosed };
  if (!hasActionPermission(businessId, userId, module, "post") || !hasActionPermission(businessId, userId, module, "create")) return { message: noRight(`post ${note}s`), person: true };
  // Whoever could not have posted the invoice alone can't cancel it alone either.
  if (!noteStart(sqlite, SIDES[side].notes, invoice.id).complete) return { message: restUnclear(note) };
  if (!part && evaluateApprovalRequirement(businessId, userId, source, invoice.baseTotalMinor, sqlite).requiresApproval) return { message: `Ask an approver to cancel this ${label === "sales invoice" ? "invoice" : label}.`, person: true };
  return null;
}

/**
 * The copy keeps the bill's dates, and the void that goes with it is on them
 * too. Not after a payment or note on it with an exchange difference was
 * voided (or is voided with it in another currency): that difference is in the books until the day of that void, so taking
 * the bill out before it leaves the ledger and the ageing apart in between.
 */
const keepsDates = (sqlite: Sqlite, side: InvoiceSide, way: CancelWay, invoice: InvoiceRow) => side === "purchases" && way === "void" && billDatesOpen(sqlite, invoice)
  && !(invoice.notes.length && invoice.currencyCode !== getBaseCurrency(sqlite).code)
  && !sqlite.prepare(`SELECT 1 FROM supplier_payment_allocations a INNER JOIN supplier_payments p ON p.id = a.payment_id WHERE a.purchase_invoice_id = @bill AND p.document_status = 'void' AND a.realized_fx_amount <> 0
    UNION ALL SELECT 1 FROM debit_note_allocations a INNER JOIN debit_notes n ON n.id = a.debit_note_id WHERE a.purchase_invoice_id = @bill AND n.document_status = 'void' AND a.realized_fx_amount <> 0 LIMIT 1`).get({ bill: invoice.id });

/** Why no corrected copy can be made, or null. */
function copyObstacle(businessId: string, userId: string, sqlite: Sqlite, side: InvoiceSide, invoice: InvoiceRow): string | null {
  const { module, fulfilment, invoice: label } = SIDES[side];
  const copy = liveCopyOf(sqlite, fulfilment.order, invoice.id);
  if (copy) return `${invoice.number} already has a corrected copy, ${copy.number}.`;
  if (!hasActionPermission(businessId, userId, module, "create")) return noRight(`create ${label}s`);
  return null;
}

const deliverySentence = (side: InvoiceSide, numbers: readonly string[], one: string, many: string) => namedSentence(deliveryWords(SIDES[side].fulfilment).title, numbers, one, many);

/** "Delivery note DEL-0001 …" with the verb that fits; at most three are named. */
function namedSentence(title: string, numbers: readonly string[], one: string, many: string) {
  if (!numbers.length) return [];
  if (numbers.length === 1) return [`${title} ${numbers[0]} ${one}`];
  const named = numbers.length > 3 ? `${numbers.slice(0, 3).join(", ")} and ${numbers.length - 3} more` : `${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)}`;
  return [`${title}s ${named} ${many}`];
}

/** What can be done with this posted invoice and what will happen, for the dialog. */
export function getCancelPlan(businessId: string, userId: string, side: InvoiceSide, invoiceId: string): CancelPlan {
  assertMutationPermission(businessId, userId, SIDES[side].module, "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  return planFor(businessId, userId, sqlite, side, loadInvoice(sqlite, side, invoiceId));
}

const refused = (message: string, links: DocumentLink[] = []): CancelPlan => ({ question: null, outcomes: [{ choice: "cancel", way: "none", lines: [], blocked: message, ...(links.length ? { links } : {}), reasonRequired: false }] });

function planFor(businessId: string, userId: string, sqlite: Sqlite, side: InvoiceSide, invoice: InvoiceRow): CancelPlan {
  const s = SIDES[side];
  const { number } = invoice;
  const money = (minor: number) => moneyText(minor, invoice.currencyCode, getCurrency(sqlite, invoice.currencyCode).minor_unit);
  if (invoice.status !== "posted") return refused(`Only a posted ${s.invoice} can be cancelled or corrected.`);
  const live = `${s.fulfilment.documentInvoice} = ? AND document_status <> 'void'`;
  const deliveries = sqlite.prepare(`SELECT ${s.fulfilment.documentNumber} FROM ${s.fulfilment.documents} WHERE ${live} ORDER BY date, created_at, rowid`).pluck().all(invoice.id) as string[];
  const cheques = openChequesOf(sqlite, s.fulfilment.documentInvoice, invoice.id).map((cheque) => cheque.number);
  const toCopy = [
    ...deliverySentence(side, deliveries, "goes to the copy.", "go to the copy."),
    ...namedSentence("Cheque", cheques, "goes to the copy.", "go to the copy."),
  ];
  const opens = "A draft copy with a new number opens for you to correct and post.";
  /** Posting the copy does it (settlement/copy-credit.ts). */
  const goesToCopy = (minor: number) => (minor > 0 ? [`The ${money(minor)} already paid moves to it when you post it.`] : []);

  // Cancelled in full already: a copy is all that is left to make.
  const cancelledBy = notesCancelling(listInvoiceNotes(sqlite, s.notes, invoice.id), invoice.totalMinor);
  if (cancelledBy.length) {
    const names = cancelledBy.map((note) => note.number).join(", ");
    const inStock = side === "purchases" && debitNoteStockBlock(sqlite, invoice.id)
      ? `The cost of the inventory items on ${number} is still on the inventory account, so a copy would count it twice. Cancel debit note${cancelledBy.length > 1 ? "s" : ""} ${names} first, then cancel ${number} with a corrected copy.`
      : null;
    const blocked = copyObstacle(businessId, userId, sqlite, side, invoice) ?? inStock;
    return { question: null, outcomes: [{ choice: "copy", way: "none", lines: blocked ? [] : [`${number} stays cancelled with ${s.note}${cancelledBy.length > 1 ? "s" : ""} ${names}. ${opens}`, ...goesToCopy(cancelledBy.reduce((sum, note) => sum + (getCreditState(sqlite, s.party, "note", note.id)?.unallocatedMinor ?? 0), 0)), ...toCopy], blocked, ...noteLinks(side, cancelledBy), reasonRequired: true }] };
  }
  const draft = draftNoteOn(sqlite, s.notes, invoice.id);
  if (draft) return refused(draft.message, [draft.link]);
  // An e-invoice waiting to be sent: cancelling the submission lets the invoice be voided, instead of
  // the customer receiving it and then its credit note. While the account's e-invoicing module is off
  // nothing is being sent, and voiding takes it off the queue itself.
  const queued = side === "sales" && sqlite.prepare("SELECT 1 FROM einvoice_documents WHERE source_type = 'sales_invoice' AND source_id = ? AND status = 'Queued'").get(invoice.id);
  if (queued && eInvoicingAllowedForAccount(businessId)) return refused("This invoice's e-invoice is queued for sending. Cancel the submission in E-invoicing first.");

  const settledMinor = side === "sales" ? allocatedForInvoice(sqlite, invoice.id) : paidForPurchaseInvoice(sqlite, invoice.id);
  const noVoid = voidObstacle(businessId, userId, sqlite, side, invoice, settledMinor);
  if (noVoid?.stop) return refused(noVoid.stop);
  const noNote = noteObstacle(businessId, userId, sqlite, side, invoice);
  // A person who may not post the credit note is still asked: a void would be wrong for an invoice the customer has.
  const asks = side === "sales" && !noVoid && (!noNote || Boolean(noNote.person));
  const ways: CancelWay[] = noVoid ? ["note"] : asks ? ["void", "note"] : ["void"];

  const leftMinor = invoice.totalMinor - invoice.notedMinor;
  // Its own notes are voided with a bill; a note for the rest first takes what is still open.
  const beyondMinor = { void: settledMinor - notesOnInvoice(invoice.notes).totalMinor, note: leftMinor - Math.max(0, invoice.totalMinor - settledMinor), none: 0 };
  // What was closed without money is no credit; a bank charge is, as the customer paid it (closed-rest-service.ts).
  const rests = closedRestsOn(sqlite, s.party, invoice.id);
  const neverPaid = { void: rests, note: beyondMinor.note > 0 ? rests.filter((rest) => rest.as === "write_off") : [], none: [] };
  const takenBackMinor = (way: CancelWay) => Math.min(Math.max(0, beyondMinor[way]), neverPaid[way].reduce((sum, rest) => sum + rest.minor, 0));
  const creditMinor = { void: beyondMinor.void - takenBackMinor("void"), note: beyondMinor.note - takenBackMinor("note"), none: 0 };
  const chargedMinor = rests.reduce((sum, rest) => sum + (rest.as === "bank_charge" ? rest.minor : 0), 0);
  const closedLines = (way: CancelWay) => [
    ...(takenBackMinor(way) > 0 ? [`${money(takenBackMinor(way))} closed as a small difference was never paid and is taken back.`] : []),
    ...(way === "note" && chargedMinor > 0 && creditMinor.note > 0 ? [`The bank charge of ${money(chargedMinor)} is part of that credit and stays a cost.`] : []),
  ];
  const waiting = waitingFor(sqlite, side, invoice);
  // That an earlier credit note stands in the way of a void is no news beside a note for the rest.
  const cantVoid = noVoid && !(side === "sales" && invoice.notes.length) ? `${number} can't be cancelled, because ${noVoid.because}.` : "";
  /** Why a note is needed for it, when that is so. */
  const why = cantVoid ? `, because ${noVoid!.because}` : "";
  const noteNumbers = shortList(invoice.notes.map((note) => note.number));
  const several = invoice.notes.length > 1;
  const outcome = (choice: CancelChoice, way: CancelWay): CancelOutcome => {
    const held = restInClosedMonth(sqlite, s.party, neverPaid[way], invoice.currencyCode) ?? (way === "void" ? restElsewhere(sqlite, s.party, invoice.id, invoice.currencyCode) : null);
    if (held) return { choice, way, lines: cantVoid ? [cantVoid] : [], blocked: held.message, links: held.links, reasonRequired: false };
    const blocked = (way === "note" ? noNote?.message : null) ?? (choice === "copy" ? copyObstacle(businessId, userId, sqlite, side, invoice) : null) ?? null;
    if (blocked) return { choice, way, lines: cantVoid ? [cantVoid] : [], blocked, ...noteLinks(side, invoice.notes), reasonRequired: false };
    // The window has a field for the day of a cancellation.
    const today = choice === "copy" ? " today" : "";
    const first = way === "void"
      ? invoice.notes.length ? `${number} and ${s.note}${several ? "s" : ""} ${noteNumbers} are cancelled. They stay in the list and no longer count.` : `${number} is cancelled. ${NO_LONGER_COUNTS}`
      : invoice.notes.length ? `${side === "sales" ? "A credit note" : "A debit note"} for the rest, ${money(leftMinor)}, is issued${today}${why}. ${s.note.charAt(0).toUpperCase()}${s.note.slice(1)}${several ? "s" : ""} ${noteNumbers} for ${money(invoice.notedMinor)} ${several ? "stay" : "stays"}.`
      : `${side === "sales" ? "A credit note" : "A debit note"} for the full ${money(invoice.totalMinor)} is issued${today}${why}.`;
    const goods = choice === "copy" ? toCopy
      : way === "note" ? deliverySentence(side, deliveries, `stays on it. To invoice the goods again, make a corrected copy.`, `stay on it. To invoice the goods again, make a corrected copy.`)
      : invoice.replacesId ? deliverySentence(side, deliveries, "comes off it.", "come off it.")
      : deliverySentence(side, deliveries, `comes off it and can be invoiced again.`, `come off it and can be invoiced again.`);
    return {
      choice, way,
      lines: [first, ...closedLines(way), ...waiting, ...goods, ...(choice === "copy" ? [opens, ...goesToCopy(creditMinor[way])] : [])],
      blocked: null,
      freedMinor: Math.max(0, creditMinor[way]),
      ...(choice === "cancel" ? { day: cancelDay(sqlite, side, invoice, way) } : {}),
      ...noteLinks(side, invoice.notes),
      reasonRequired: choice === "copy" || way === "note",
    };
  };
  return {
    question: asks ? { yes: wasEmailed(sqlite, invoice.id) } : null,
    outcomes: (["cancel", "copy"] as const).flatMap((choice) => ways.map((way) => outcome(choice, way))),
  };
}

/** A void counts on the invoice's own day, as if it had never been there; a note on the day it is made. */
export function cancelDay(sqlite: Sqlite, side: InvoiceSide, invoice: InvoiceRow, way: CancelWay) {
  const latest = invoice.invoiceDate > getBusinessTodayIso() ? invoice.invoiceDate : getBusinessTodayIso();
  const earliest = way === "void" ? earliestInvoiceVoid(sqlite, side, { id: invoice.id, date: invoice.invoiceDate }) : invoice.invoiceDate;
  return { day: way === "void" ? earliest : latest, earliest, latest };
}

/** The day chosen for it, between those. */
export function checkedCancelDay(sqlite: Sqlite, side: InvoiceSide, invoice: InvoiceRow, day: string | undefined, way: CancelWay = "note") {
  if (!day) return undefined;
  const { earliest, latest } = cancelDay(sqlite, side, invoice, way);
  if (!isDateOnly(day) || day < earliest || day > latest) throw new Error(earliest === latest ? `Choose ${formatDate(latest)}.` : `Choose a day from ${formatDate(earliest)} to ${formatDate(latest)}.`);
  return day;
}

/** Receipts (payments) on the invoice that wait for approval: they can't be posted once it is cancelled. */
function waitingFor(sqlite: Sqlite, side: InvoiceSide, invoice: InvoiceRow): string[] {
  const { payments, number, allocations, payment, invoice: column, label } = SIDES[side].waiting;
  const numbers = sqlite.prepare(`SELECT DISTINCT p.${number} FROM ${allocations} a INNER JOIN ${payments} p ON p.id = a.${payment}
    WHERE a.${column} = ? AND p.document_status = 'pending_approval' ORDER BY p.date, p.created_at`).pluck().all(invoice.id) as string[];
  return namedSentence(label, numbers, `is waiting for approval and can't be posted until ${invoice.number} is taken off it.`, `are waiting for approval and can't be posted until ${invoice.number} is taken off them.`);
}

/**
 * Cancels a posted invoice in the way the plan offers, and makes its corrected
 * draft copy when asked. `way` is what the person confirmed: when that is not
 * open any more (a receipt came in meanwhile), nothing is done.
 */
export function cancelOrCorrectInvoice(
  businessId: string,
  userId: string,
  side: InvoiceSide,
  invoiceId: string,
  input: { choice: CancelChoice; way: CancelWay; reason?: string; /** The number of the supplier's credit note. */ reference?: string; /** Of a cancellation: when it counts. */ day?: string },
): { noteId: string | null; copyId: string | null; /** What came off a voided bill and is unused now. */ freed: FreedMoney[] } {
  const s = SIDES[side];
  if (input.choice === "copy") assertMutationPermission(businessId, userId, s.module, "create");
  if (input.way === "void") assertMutationPermission(businessId, userId, s.module, "delete");
  if (input.way === "note") assertMutationPermission(businessId, userId, s.module, "post");
  const { sqlite, paths } = getBusinessDb(businessId, userId);
  const reason = input.reason?.trim() ?? "";
  const copiedFiles: string[] = [];
  let noteId: string | null = null;
  let copyId: string | null = null;
  let moved: Delivery[] = [];
  let freed: FreedMoney[] = [];
  let invoice!: InvoiceRow;
  try {
    sqlite.transaction(() => {
      invoice = loadInvoice(sqlite, side, invoiceId);
      const plan = planFor(businessId, userId, sqlite, side, invoice);
      const outcome = plan.outcomes.find((entry) => entry.choice === input.choice && entry.way === input.way);
      if (!outcome) throw new Error(plan.outcomes.find((entry) => entry.blocked)?.blocked ?? `${invoice.number} has changed since this window was opened. Close it and try again.`);
      if (outcome.blocked) throw new Error(outcome.blocked);
      if (outcome.reasonRequired && !reason) throw new Error("Enter a reason.");

      const day = input.choice === "cancel" ? checkedCancelDay(sqlite, side, invoice, input.day, input.way) : undefined;
      const onOriginalDates = input.choice === "copy" && keepsDates(sqlite, side, input.way, invoice);
      if (input.way === "void") {
        const options = { reason, keepDeliveries: input.choice === "copy", day };
        if (side === "sales") voidInvoice(businessId, userId, invoiceId, options);
        else {
          // The notes first: what they settled is open again, and none is left that belongs to a void bill.
          for (const note of invoice.notes) voidDebitNote(businessId, userId, note.id, { day: day && day > note.date ? day : undefined });
          freed = takePaymentsOff(businessId, userId, sqlite, invoiceId);
          voidPurchaseInvoice(businessId, userId, invoiceId, options);
        }
      } else if (input.way === "note") {
        noteId = side === "sales" ? cancelInvoiceWithCreditNote(businessId, userId, invoiceId, { reason, day }) : cancelPurchaseInvoiceWithDebitNote(businessId, userId, invoiceId, { reason, reference: input.reference, day });
      }
      if (input.choice === "copy") {
        copyId = makeCopy(businessId, userId, sqlite, side, invoice, onOriginalDates);
        moved = moveDeliveriesToInvoice(sqlite, s.fulfilment, invoiceId, copyId);
        handChequesToCopy(businessId, userId, sqlite, s.fulfilment.documentInvoice, invoice, { id: copyId, number: loadInvoice(sqlite, side, copyId).number });
        copyCustomFieldValuesInTransaction(sqlite, s.source, invoiceId, copyId);
        copyDocumentTemplate(businessId, userId, s.template, invoiceId, copyId);
        // The supplier's own bill belongs to the copy as well.
        if (side === "purchases") copyDocumentAttachmentsInTransaction(sqlite, paths.attachments, "purchase_invoice", invoiceId, copyId, copiedFiles);
      }
    }).immediate();
  } catch (error) {
    removeStoredFiles(paths.attachments, copiedFiles);
    throw error;
  }

  if (copyId) {
    const copyNumber = loadInvoice(sqlite, side, copyId).number;
    recordActivity(businessId, {
      userId,
      action: "reissued",
      entityType: s.source,
      entityId: invoiceId,
      entityNumber: invoice.number,
      summary: `Made corrected copy ${copyNumber} of ${s.invoice} ${invoice.number} (${reason})`,
      details: { method: input.way, newInvoiceId: copyId, noteId },
    });
    logDeliveries(businessId, userId, s.fulfilment, moved, (name) => `Moved ${name} from ${s.invoice} ${invoice.number} to its corrected copy ${copyNumber}`, { invoiceId: copyId });
  }
  return { noteId, copyId, freed };
}

export type FreedMoney = { kind: "payment" | "note"; sourceId: string; amountMinor: number };

/** What was paid on a bill comes off it and stays as credit on the payment (or on another bill's debit note). */
function takePaymentsOff(businessId: string, userId: string, sqlite: Sqlite, billId: string): FreedMoney[] {
  takeBackClosedRests(businessId, userId, sqlite, supplierPaymentConfig, billId, { all: true });
  const allocations = sqlite.prepare(`SELECT 'payment' AS kind, a.id, a.payment_id AS sourceId, COALESCE(a.foreign_amount_allocated, a.amount_minor) AS amountMinor FROM supplier_payment_allocations a INNER JOIN supplier_payments p ON p.id = a.payment_id AND p.document_status = 'posted' WHERE a.purchase_invoice_id = @bill
    UNION ALL SELECT 'note', a.id, a.debit_note_id, a.amount_minor FROM debit_note_allocations a INNER JOIN debit_notes n ON n.id = a.debit_note_id AND n.document_status = 'posted' WHERE a.purchase_invoice_id = @bill`).all({ bill: billId }) as (FreedMoney & { id: string })[];
  for (const { kind, id } of allocations) removeCreditAllocation(businessId, userId, "supplier", kind, id);
  // A debit note that was on this bill first covers the bill it was issued against again.
  return allocations.map(({ kind, sourceId, amountMinor }) => ({ kind, sourceId, amountMinor: Math.min(amountMinor, getCreditState(sqlite, "supplier", kind, sourceId)?.unallocatedMinor ?? 0) }));
}

/**
 * The draft copy. It takes the original's place on its order, line for line
 * (the original stops counting there). An order or quote that is no longer in
 * force takes no invoice, so that link is left out.
 */
function makeCopy(businessId: string, userId: string, sqlite: Sqlite, side: InvoiceSide, invoice: InvoiceRow, keepDates: boolean): string {
  const orderId = invoice.orderOpen ? invoice.orderId ?? "" : "";
  if (side === "purchases") return duplicatePurchaseInvoice(businessId, userId, invoice.id, { replacesInvoiceId: invoice.id, purchaseOrderId: orderId, keepDates });
  const quoteOpen = invoice.quoteId && !fails(() => assertQuoteLinkable(sqlite, { table: "sales_quotes", id: invoice.quoteId!, partyColumn: "customer_id", partyId: invoice.partyId }));
  return duplicateInvoice(businessId, userId, invoice.id, { links: { salesOrderId: orderId, quoteId: quoteOpen ? invoice.quoteId! : "" }, replacesInvoiceId: invoice.id });
}

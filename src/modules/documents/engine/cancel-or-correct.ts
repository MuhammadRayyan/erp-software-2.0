import "server-only";

import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { formatMoney, getBusinessTodayIso } from "@/core/format";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { hasActionPermission } from "@/core/permissions/permissions";
import { assertDateNotLocked, isDateLocked } from "@/modules/accounting/services/financial-lock-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { evaluateApprovalRequirement } from "@/modules/approvals/approval-policy";
import { copyDocumentAttachmentsInTransaction, removeStoredFiles } from "@/modules/attachments/document-attachment-service";
import { moveChequesToCopy, openChequesOf } from "@/modules/banking/invoice-cheques";
import { getCurrency } from "@/modules/currency/currency";
import { correctedCopyRate, resolveRateSnapshot } from "@/modules/currency/validation";
import { copyCustomFieldValuesInTransaction } from "@/modules/custom-fields/custom-field-service";
import { cancelPurchaseInvoiceWithDebitNote } from "@/modules/debit-notes/debit-note-service";
import { copyDocumentTemplate } from "@/modules/document-templates/template-service";
import { deliveryVoidBlock, deliveryWords, logDeliveries, moveDeliveriesToInvoice, type Delivery } from "@/modules/documents/engine/invoice-deliveries";
import { debitNoteStockBlock, listInvoiceNotes, liveCopyOf, notesCancelling, noteVoidBlock, PURCHASE_NOTES, SALES_NOTES } from "@/modules/documents/engine/invoice-notes";
import { assertQuoteLinkable } from "@/modules/documents/engine/document-sql";
import { PURCHASE_FULFILMENT, SALES_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import { sourceLockReason } from "@/modules/documents/source-mutability";
import { eInvoicingAllowedForAccount } from "@/modules/einvoicing/account-module";
import { billDatesOpen, duplicatePurchaseInvoice, paidForPurchaseInvoice, voidPurchaseInvoice } from "@/modules/purchase-invoices/purchase-invoice-service";
import { cancelInvoiceWithCreditNote } from "@/modules/sales-credit-notes/credit-note-service";
import { allocatedForInvoice, duplicateInvoice, voidInvoice } from "@/modules/sales-invoices/invoice-service";
import { removeCreditAllocation } from "@/modules/settlement/party-credit-service";
import { assertVatDateUnlocked, assertVatSourceUnlocked, assertVoidInSameVatPeriod } from "@/modules/tax/tax-lock-service";

/**
 * "Cancel or correct" on a posted sales or purchase invoice: one action, the
 * way worked out here.
 *
 *  - It is voided, or cancelled by a credit (debit) note for its full amount.
 *    A sales invoice the customer has is corrected by a credit note (UAE VAT
 *    law), so the person is asked when both ways are open. A void needs an open
 *    period and VAT return, no e-invoice sent, nothing paid and no stock
 *    delivered from it.
 *  - A bill is voided while its period and VAT return are open; what was paid
 *    on it comes off first and stays as supplier credit. After that a debit
 *    note takes its place, but not for stock: it doesn't take goods off the
 *    inventory account.
 *  - The copy and the original are never both in the books of one month: a
 *    voided bill's copy keeps the bill's dates while those are open, and the
 *    bill is reversed on them, as an edit would do. Any other copy is dated
 *    today, like the void or the note that cancels its original.
 *  - A corrected copy is a draft with a new number that points at the invoice
 *    it replaces and takes over its order, deliveries, cheques not cleared yet,
 *    custom fields and template, and a bill's own number and files too. An invoice that notes
 *    cancelled already can still get one.
 *
 * The plan is what the dialog shows; the command works it out again and runs
 * all steps in one transaction, so if one fails nothing changes.
 */

type Sqlite = Database.Database;

const SIDES = {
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
  reasonRequired: boolean;
};

export type CancelPlan = {
  /** Both ways are open, so the person says whether the customer has the invoice; `yes`: what is chosen at first. */
  question: { yes: boolean } | null;
  outcomes: CancelOutcome[];
};

type InvoiceRow = {
  id: string; number: string; status: string; currencyCode: string; totalMinor: number; baseTotalMinor: number;
  invoiceDate: string; taxDate: string; orderId: string | null; orderOpen: number; quoteId: string | null; partyId: string;
  replacesId: string | null; exchangeRateDate: string; exchangeRateSource: string;
};

function loadInvoice(sqlite: Sqlite, side: InvoiceSide, invoiceId: string): InvoiceRow {
  const { fulfilment, notes, invoice } = SIDES[side];
  const o = fulfilment.order;
  const row = sqlite.prepare(`SELECT si.id, si.${o.invoiceNumber} AS number, si.document_status AS status, si.currency_code AS currencyCode, si.total_minor AS totalMinor,
      si.base_total_minor AS baseTotalMinor, si.invoice_date AS invoiceDate, si.tax_date AS taxDate, si.${o.invoiceOrder} AS orderId,
      COALESCE(o.${o.orderStatus} IN ('${o.open}', '${o.done}'), 0) AS orderOpen, ${o.quoteColumn ? `si.${o.quoteColumn}` : "NULL"} AS quoteId, si.${notes.party}_id AS partyId,
      si.${o.replaces} AS replacesId, si.exchange_rate_date AS exchangeRateDate, si.exchange_rate_source AS exchangeRateSource
    FROM ${o.invoices} si LEFT JOIN ${o.orders} o ON o.id = si.${o.invoiceOrder} WHERE si.id = ?`).get(invoiceId) as InvoiceRow | undefined;
  if (!row) throw new Error(`This ${invoice} was not found.`);
  return row;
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

const fails = (check: () => void) => failure(check) !== null;
function failure(check: () => void): string | null {
  try {
    check();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const noRight = (what: string) => `You don't have the right to ${what}. Ask someone who does.`;

/**
 * Why the invoice can't be voided: `because` ends "It can't be voided,
 * because …". `stop`: a note is no way round it, this must be solved first.
 */
function voidObstacle(businessId: string, userId: string, sqlite: Sqlite, side: InvoiceSide, invoice: InvoiceRow, settledMinor: number): { because: string; stop?: string } | null {
  const { source, module, fulfilment } = SIDES[side];
  const may = (action: "delete" | "post") => hasActionPermission(businessId, userId, module, action);
  const today = getBusinessTodayIso();
  const stock = deliveryVoidBlock(sqlite, fulfilment, invoice.id);
  if (side === "purchases") {
    if (stock) return { because: "its goods are in stock", stop: stock.message };
  } else {
    if (settledMinor > 0) return { because: "receipts or credit are applied to it" };
    if (sourceLockReason(sqlite, "sales_invoice", invoice.id, "void", businessId)) {
      const status = sqlite.prepare("SELECT status FROM einvoice_documents WHERE source_type = 'sales_invoice' AND source_id = ?").pluck().get(invoice.id);
      return { because: status === "Held" ? "its e-invoice is on hold" : status === "Failed" ? "its e-invoice may have been sent" : "its e-invoice was sent" };
    }
    if (stock) return { because: `${stock.reason.charAt(0).toLowerCase()}${stock.reason.slice(1, -1)}` };
  }
  if (isDateLocked(sqlite, invoice.invoiceDate)) return { because: "it is in a closed period" };
  if (isDateLocked(sqlite, today)) return { because: "today is in a closed period" };
  if (fails(() => assertVatSourceUnlocked(sqlite, source, invoice.id, invoice.taxDate))) return { because: "its VAT return is finalized" };
  if (side === "sales" && fails(() => assertVoidInSameVatPeriod(sqlite, source, invoice.id, invoice.taxDate, today))) return { because: "its VAT is in another VAT period" };
  if (!may("delete")) return { because: "you don't have the right to void it", ...(side === "purchases" ? { stop: noRight("void purchase invoices") } : {}) };
  if (side === "purchases" && settledMinor > 0 && !may("post")) return { because: "payments or credit are applied to it", stop: noRight("take payments off a purchase invoice") };
  return null;
}

/** Why a note for the full amount can't cancel the invoice, or null. `person`: it is this person who may not. */
function noteObstacle(businessId: string, userId: string, sqlite: Sqlite, side: InvoiceSide, invoice: InvoiceRow): { message: string; person?: boolean } | null {
  const { source, module, note, invoice: label, fulfilment } = SIDES[side];
  const later = (date: string) => (date > getBusinessTodayIso() ? date : getBusinessTodayIso());
  const o = fulfilment.order;
  if (invoice.totalMinor <= 0) return { message: `Its total is zero, so there is nothing for a ${note} to take off.` };
  const stock = side === "purchases" && debitNoteStockBlock(sqlite, invoice.id);
  if (stock) return { message: stock };
  const closed = failure(() => assertDateNotLocked(sqlite, later(invoice.invoiceDate), side === "sales" ? "Credit notes" : "Debit notes"));
  if (closed) return { message: closed };
  const taxCodes = sqlite.prepare(`SELECT DISTINCT tax_code_id FROM ${o.invoiceLines} WHERE ${o.invoiceLineInvoice} = ?`).pluck().all(invoice.id) as string[];
  const vatClosed = failure(() => assertVatDateUnlocked(sqlite, later(invoice.taxDate), taxCodes));
  if (vatClosed) return { message: vatClosed };
  if (!hasActionPermission(businessId, userId, module, "post") || !hasActionPermission(businessId, userId, module, "create")) return { message: noRight(`post ${note}s`), person: true };
  // Whoever could not have posted the invoice alone can't cancel it alone either.
  if (evaluateApprovalRequirement(businessId, userId, source, invoice.baseTotalMinor, sqlite).requiresApproval) return { message: `Ask an approver to cancel this ${label === "sales invoice" ? "invoice" : label}.`, person: true };
  return null;
}

/**
 * The copy keeps the bill's dates, and the void that goes with it is on them
 * too. Not after a payment or note on it with an exchange difference was
 * voided: that difference is in the books until the day of that void, so taking
 * the bill out before it leaves the ledger and the ageing apart in between.
 */
const keepsDates = (sqlite: Sqlite, side: InvoiceSide, way: CancelWay, invoice: InvoiceRow) => side === "purchases" && way === "void" && billDatesOpen(sqlite, invoice)
  && !sqlite.prepare(`SELECT 1 FROM supplier_payment_allocations a INNER JOIN supplier_payments p ON p.id = a.payment_id WHERE a.purchase_invoice_id = @bill AND p.document_status = 'void' AND a.realized_fx_amount <> 0
    UNION ALL SELECT 1 FROM debit_note_allocations a INNER JOIN debit_notes n ON n.id = a.debit_note_id WHERE a.purchase_invoice_id = @bill AND n.document_status = 'void' AND a.realized_fx_amount <> 0 LIMIT 1`).get({ bill: invoice.id });

/** Why no corrected copy can be made this way, or null. */
function copyObstacle(businessId: string, userId: string, sqlite: Sqlite, side: InvoiceSide, way: CancelWay, invoice: InvoiceRow): string | null {
  const { module, fulfilment, invoice: label } = SIDES[side];
  const copy = liveCopyOf(sqlite, fulfilment.order, invoice.id);
  if (copy) return `${invoice.number} already has a corrected copy, ${copy.number}.`;
  if (!hasActionPermission(businessId, userId, module, "create")) return noRight(`create ${label}s`);
  const today = getBusinessTodayIso();
  if (keepsDates(sqlite, side, way, invoice) || Object.keys(correctedCopyRate(invoice, today)).length === 0) return null;
  const o = fulfilment.order;
  const taxCodeIds = sqlite.prepare(`SELECT DISTINCT tax_code_id FROM ${o.invoiceLines} WHERE ${o.invoiceLineInvoice} = ?`).pluck().all(invoice.id) as string[];
  return fails(() => resolveRateSnapshot(sqlite, { currencyCode: invoice.currencyCode, relevantDate: today, taxCodeIds, enforceVatPolicy: true }))
    ? `The copy is dated today, and ${invoice.currencyCode} has no exchange rate for today. Add it in Settings → Currencies first.`
    : null;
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

const refused = (message: string): CancelPlan => ({ question: null, outcomes: [{ choice: "cancel", way: "none", lines: [], blocked: message, reasonRequired: false }] });

function planFor(businessId: string, userId: string, sqlite: Sqlite, side: InvoiceSide, invoice: InvoiceRow): CancelPlan {
  const s = SIDES[side];
  const { number } = invoice;
  const money = (minor: number) => formatMoney(minor, invoice.currencyCode, getCurrency(sqlite, invoice.currencyCode).minor_unit).replaceAll("\u00a0", " ");
  if (invoice.status !== "posted") return refused(`Only a posted ${s.invoice} can be cancelled or corrected.`);
  const live = `${s.fulfilment.documentInvoice} = ? AND document_status <> 'void'`;
  const deliveries = sqlite.prepare(`SELECT ${s.fulfilment.documentNumber} FROM ${s.fulfilment.documents} WHERE ${live} ORDER BY date, created_at, rowid`).pluck().all(invoice.id) as string[];
  const cheques = openChequesOf(sqlite, s.fulfilment.documentInvoice, invoice.id).map((cheque) => cheque.number);
  const toCopy = [
    ...deliverySentence(side, deliveries, "goes to the copy.", "go to the copy."),
    ...namedSentence("Cheque", cheques, "goes to the copy.", "go to the copy."),
  ];
  const opens = "A draft copy with a new number opens for you to correct and post.";

  // Cancelled in full already: a copy is all that is left to make.
  const cancelledBy = notesCancelling(listInvoiceNotes(sqlite, s.notes, invoice.id), invoice.totalMinor);
  if (cancelledBy.length) {
    const names = cancelledBy.map((note) => note.number).join(", ");
    const inStock = side === "purchases" && debitNoteStockBlock(sqlite, invoice.id)
      ? `The cost of the inventory items on ${number} is still on the inventory account, so a copy would count it twice. Void debit note${cancelledBy.length > 1 ? "s" : ""} ${names} first, then use Cancel or correct on ${number}.`
      : null;
    const blocked = copyObstacle(businessId, userId, sqlite, side, "none", invoice) ?? inStock;
    return { question: null, outcomes: [{ choice: "copy", way: "none", lines: blocked ? [] : [`${number} stays cancelled with ${s.note}${cancelledBy.length > 1 ? "s" : ""} ${names}. ${opens}`, ...toCopy], blocked, reasonRequired: true }] };
  }
  const noteBlock = noteVoidBlock(sqlite, s.notes, invoice);
  if (noteBlock) return refused(noteBlock.includes("issued against") ? `${noteBlock.slice(0, -1)}, or make a new ${s.note} for the rest.` : noteBlock);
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

  const settled = (choice: CancelChoice, way: CancelWay) => settledMinor <= 0 ? [] : [
    `${money(settledMinor)} already applied to it ${way === "void" ? "stays as" : "becomes"} ${s.party} credit. You can ${side === "sales" ? "refund it or use it" : "use it"} on ${choice === "copy" ? "the corrected copy" : s.another}${side === "sales" ? "" : ", or record a refund"}.`,
  ];
  const waiting = waitingFor(sqlite, side, invoice);
  const cantVoid = noVoid ? `${number} can't be voided, because ${noVoid.because}.` : "";
  const outcome = (choice: CancelChoice, way: CancelWay): CancelOutcome => {
    const blocked = (way === "note" ? noNote?.message : null) ?? (choice === "copy" ? copyObstacle(businessId, userId, sqlite, side, way, invoice) : null) ?? null;
    if (blocked) return { choice, way, lines: cantVoid ? [cantVoid] : [], blocked, reasonRequired: false };
    const first = way === "void"
      ? `${number} is voided: it stays in the list, and its amounts are reversed.`
      : `${side === "sales" ? "A credit note" : "A debit note"} for the full ${money(invoice.totalMinor)} is issued today.${cantVoid && ` ${cantVoid}`}`;
    const goods = choice === "copy" ? toCopy
      : way === "note" ? deliverySentence(side, deliveries, `stays on it. To invoice the goods again, make a corrected copy.`, `stay on it. To invoice the goods again, make a corrected copy.`)
      : invoice.replacesId ? deliverySentence(side, deliveries, "comes off it.", "come off it.")
      : deliverySentence(side, deliveries, `comes off it and can be invoiced again.`, `come off it and can be invoiced again.`);
    return {
      choice, way,
      lines: [first, ...settled(choice, way), ...waiting, ...goods, ...(choice === "copy" ? [opens] : [])],
      blocked: null,
      reasonRequired: choice === "copy" || way === "note",
    };
  };
  return {
    question: asks ? { yes: wasEmailed(sqlite, invoice.id) } : null,
    outcomes: (["cancel", "copy"] as const).flatMap((choice) => ways.map((way) => outcome(choice, way))),
  };
}

/** Receipts (payments) on the invoice that wait for approval: they can't be posted once it is cancelled. */
function waitingFor(sqlite: Sqlite, side: InvoiceSide, invoice: InvoiceRow): string[] {
  const { payments, number, allocations, payment, invoice: column, label } = SIDES[side].waiting;
  const numbers = sqlite.prepare(`SELECT DISTINCT p.${number} FROM ${allocations} a INNER JOIN ${payments} p ON p.id = a.${payment}
    WHERE a.${column} = ? AND p.document_status = 'pending_approval' ORDER BY p.date, p.created_at`).pluck().all(invoice.id) as string[];
  return namedSentence(label, numbers, `is waiting for approval and can't be posted until ${invoice.number} is taken off it.`, `are waiting for approval and can't be posted until ${invoice.number} is taken off them.`);
}

const wasEmailed = (sqlite: Sqlite, invoiceId: string) =>
  Boolean(sqlite.prepare("SELECT 1 FROM sent_emails WHERE related_entity_type = 'sales_invoice' AND related_entity_id = ? AND status IN ('sent', 'delivered') LIMIT 1").get(invoiceId));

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
  input: { choice: CancelChoice; way: CancelWay; reason?: string },
): { noteId: string | null; copyId: string | null } {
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
  let invoice!: InvoiceRow;
  try {
    sqlite.transaction(() => {
      invoice = loadInvoice(sqlite, side, invoiceId);
      const plan = planFor(businessId, userId, sqlite, side, invoice);
      const outcome = plan.outcomes.find((entry) => entry.choice === input.choice && entry.way === input.way);
      if (!outcome) throw new Error(plan.outcomes.find((entry) => entry.blocked)?.blocked ?? `${invoice.number} has changed since this window was opened. Close it and try again.`);
      if (outcome.blocked) throw new Error(outcome.blocked);
      if (outcome.reasonRequired && !reason) throw new Error("Enter a reason.");

      const onOriginalDates = input.choice === "copy" && keepsDates(sqlite, side, input.way, invoice);
      if (input.way === "void") {
        const options = { reason, keepDeliveries: input.choice === "copy" };
        if (side === "sales") voidInvoice(businessId, userId, invoiceId, options);
        else {
          takePaymentsOff(businessId, userId, sqlite, invoiceId);
          voidPurchaseInvoice(businessId, userId, invoiceId, { ...options, onItsDates: onOriginalDates });
        }
      } else if (input.way === "note") {
        noteId = (side === "sales" ? cancelInvoiceWithCreditNote : cancelPurchaseInvoiceWithDebitNote)(businessId, userId, invoiceId, { reason });
      }
      if (input.choice === "copy") {
        copyId = makeCopy(businessId, userId, sqlite, side, invoice, onOriginalDates);
        moved = moveDeliveriesToInvoice(sqlite, s.fulfilment, invoiceId, copyId);
        moveChequesToCopy(businessId, userId, sqlite, s.fulfilment.documentInvoice, invoice, { id: copyId, number: loadInvoice(sqlite, side, copyId).number });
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
  return { noteId, copyId };
}

/** What was paid on a bill comes off it and stays as credit on the payment (or on another bill's debit note). */
function takePaymentsOff(businessId: string, userId: string, sqlite: Sqlite, billId: string) {
  const allocations = sqlite.prepare(`SELECT 'payment' AS kind, a.id FROM supplier_payment_allocations a INNER JOIN supplier_payments p ON p.id = a.payment_id AND p.document_status = 'posted' WHERE a.purchase_invoice_id = @bill
    UNION ALL SELECT 'note', a.id FROM debit_note_allocations a INNER JOIN debit_notes n ON n.id = a.debit_note_id AND n.document_status = 'posted' WHERE a.purchase_invoice_id = @bill`).all({ bill: billId }) as { kind: "payment" | "note"; id: string }[];
  for (const { kind, id } of allocations) removeCreditAllocation(businessId, userId, "supplier", kind, id);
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

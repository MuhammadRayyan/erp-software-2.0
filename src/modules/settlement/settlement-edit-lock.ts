import { statusLabel } from "@/lib/status-label";
import type Database from "better-sqlite3";
import { shortList } from "@/lib/and-list";
import type { DocumentLink } from "@/lib/document-links";
import { closedPeriodText, isDateLocked } from "@/modules/accounting/services/financial-lock-service";
import { countedAsPaidText, reconciliationOfSource } from "@/modules/banking/matching-service";
import { reconciledText } from "@/modules/banking/words";
import { formatMinor, sideSql, type PartySide } from "./credit-sources";
import { REFUND_LINES } from "./refund-sql";

/**
 * What a posted receipt, payment or refund can't change any more, and why: the
 * form greys those fields, the save refuses with the same words, and the
 * Delete window says it before one clicks. The reference, the description and
 * custom fields are in neither the ledger nor the bank, so they always change.
 */

type Sqlite = Database.Database;
/** `lines`: the invoices it is used for, or the credits a refund pays back. */
export type HeldMoneyField = "party" | "date" | "account" | "amount" | "lines";
export type MoneyLock = { text: string; links?: readonly DocumentLink[]; held: readonly HeldMoneyField[] };
export type MoneyType = "receipt" | "supplier_payment" | "customer_refund" | "supplier_refund";
type EditedMoney = { id: string; date: string; documentStatus: string };

const ALL: readonly HeldMoneyField[] = ["party", "date", "account", "amount", "lines"];
const BANK_KNOWS: readonly HeldMoneyField[] = ["date", "account", "amount"];
const sideOf = (type: MoneyType): PartySide => (type === "receipt" || type === "customer_refund" ? "customer" : "supplier");
export const nounOfMoney = (type: MoneyType) => (type === "receipt" ? "receipt" : type === "supplier_payment" ? "payment" : "refund");

/** The closed month of a posted one, which leaves only its words. */
export function closedMoneyText(sqlite: Sqlite, date: string): string | null {
  const closed = closedPeriodText(sqlite, date);
  return closed && `${closed} Only the reference and description can be changed.`;
}

export type PaidBack = { amountMinor: number; baseMinor: number; /** Of the earliest refund. */ firstDate: string; firstNumber: string; links: DocumentLink[] };

/** What of a receipt or payment was paid back, and with which refunds; null when nothing was. */
export function paidBackOf(sqlite: Sqlite, side: PartySide, paymentId: string): PaidBack | null {
  const t = sideSql[side];
  const rows = sqlite.prepare(`
    SELECT id, refund_number AS number, date, amount_minor AS amount, released_carrying_amount_minor AS base
    FROM ${REFUND_LINES[side]} WHERE ${t.refundPaymentColumn} = ? AND document_status = 'posted' ORDER BY date, refund_number
  `).all(paymentId) as { id: string; number: string; date: string; amount: number; base: number }[];
  if (!rows.length) return null;
  return {
    amountMinor: rows.reduce((sum, row) => sum + row.amount, 0),
    baseMinor: rows.reduce((sum, row) => sum + row.base, 0),
    firstDate: rows[0].date,
    firstNumber: rows[0].number,
    links: rows.map(({ id, number }) => ({ number, path: `${t.module}/refunds/${id}` })),
  };
}

/** "AED 290.00 of REC-0048 was paid back with CRF-0002" */
export function paidBackText(sqlite: Sqlite, document: { number: string; currencyCode: string }, paidBack: PaidBack) {
  return `${formatMinor(sqlite, paidBack.amountMinor, document.currencyCode)} of ${document.number} was paid back with ${shortList(paidBack.links.map((link) => link.number))}`;
}

/** The cheque that made a receipt or payment when it cleared: it fixes whose money it is, the day, the account and the amount. */
export function chequeLock(sqlite: Sqlite, type: MoneyType, id: string): MoneyLock | null {
  const column = type === "receipt" ? "receipt_id" : type === "supplier_payment" ? "supplier_payment_id" : null;
  const cheque = column && sqlite.prepare(`SELECT id, pdc_number AS number FROM post_dated_cheques WHERE ${column} = ? AND status = 'cleared'`).get(id) as { id: string; number: string } | null | undefined;
  if (!cheque) return null;
  return {
    text: `This ${nounOfMoney(type)} was made when ${type === "receipt" ? `the money of cheque ${cheque.number} arrived` : `the bank paid cheque ${cheque.number}`}, which fixes its ${sideOf(type)}, date, account and amount. Delete it, then record the cheque again.`,
    links: [{ number: cheque.number, path: `banking/pdcs/${cheque.id}` }],
    held: ["party", ...BANK_KNOWS],
  };
}

/** For the form; null while everything can change. What a completed reconciliation holds is said by `BankMatchNote` above the form, so `text` leaves it out. */
export function moneyEditLock(sqlite: Sqlite, type: MoneyType, document: EditedMoney & { number: string; currencyCode: string }): MoneyLock | null {
  if (document.documentStatus !== "posted") return null;
  const closed = closedMoneyText(sqlite, document.date);
  if (closed) return { text: closed, held: ALL };
  const isPayment = type === "receipt" || type === "supplier_payment";
  const paidBack = isPayment ? paidBackOf(sqlite, sideOf(type), document.id) : null;
  const counted = countedAsPaidText(sqlite, type, document.id);
  const locks = [
    chequeLock(sqlite, type, document.id),
    paidBack && { text: `${paidBackText(sqlite, document, paidBack)}, so the ${sideOf(type)} stays.`, links: paidBack.links, held: ["party"] as const },
    counted ? { text: counted, held: BANK_KNOWS } : reconciliationOfSource(sqlite, type, document.id) ? { text: "", held: BANK_KNOWS } : null,
  ].filter((lock) => lock !== null);
  if (!locks.length) return null;
  return {
    text: locks.map((lock) => lock.text).filter(Boolean).join(" "),
    links: locks.flatMap((lock) => ("links" in lock ? lock.links ?? [] : [])),
    held: [...new Set(locks.flatMap((lock): readonly HeldMoneyField[] => lock.held))],
  };
}

/** Taken out on another day than its own: its entry and the one that takes it back both stay. */
export const hasOldVoid = (sqlite: Sqlite, id: string) => Boolean(sqlite.prepare("SELECT 1 FROM journal_entries WHERE source_id = ? LIMIT 1").get(id));
export const oldVoidText = (number: string, alsoStays?: string) =>
  `${number} was taken out of the books on a later day than its own. It stays, so that the days in between keep their figures${alsoStays ? `, and ${alsoStays} stays with it` : ""}.`;

/** Refunds that pay nothing back and still name a receipt or payment: drafts and void ones. */
function idleRefundsOf(sqlite: Sqlite, side: PartySide, paymentId: string) {
  const t = sideSql[side];
  const rows = sqlite.prepare(`
    SELECT id, refund_number AS number, document_status AS status FROM ${REFUND_LINES[side]}
    WHERE ${t.refundPaymentColumn} = ? AND document_status <> 'posted' ORDER BY date, refund_number
  `).all(paymentId) as { id: string; number: string; status: string }[];
  return rows.map((row) => ({ ...row, link: { number: row.number, path: `${t.module}/refunds/${row.id}` } }));
}

/**
 * Why a posted or void one can't be deleted and what to do first, or null. Its page asks before it offers the button, the deletion asks again.
 * One of a closed month can: it stays as void and is taken out on an open day (void-day-service.ts), where the bank keeps what it showed.
 * The same when its money came back from the bank (`onAnotherDay`).
 */
export function moneyDeleteLock(sqlite: Sqlite, type: MoneyType, document: EditedMoney & { number: string; currencyCode: string }, onAnotherDay = false): Pick<MoneyLock, "text" | "links"> | null {
  const { id, number, documentStatus: status } = document;
  if (status !== "posted" && status !== "void") return null;
  if (status === "void" && hasOldVoid(sqlite, id)) return { text: oldVoidText(number) };
  const isPayment = type === "receipt" || type === "supplier_payment";
  if (status === "posted" && (onAnotherDay || isDateLocked(sqlite, document.date))) {
    const paidBack = isPayment ? paidBackOf(sqlite, sideOf(type), id) : null;
    return paidBack && { text: `${paidBackText(sqlite, document, paidBack)}. Delete the refund${paidBack.links.length === 1 ? "" : "s"} first.`, links: paidBack.links };
  }
  const idle = isPayment ? idleRefundsOf(sqlite, sideOf(type), id) : [];
  // Before anything that can be done first: with such a refund nothing helps.
  const kept = idle.find((refund) => refund.status === "void" && hasOldVoid(sqlite, refund.id));
  if (kept) return { text: oldVoidText(kept.number, number), links: [kept.link] };
  const paidBack = isPayment && status === "posted" ? paidBackOf(sqlite, sideOf(type), id) : null;
  const refunds = [...(paidBack?.links ?? []), ...idle.map((refund) => refund.link)];
  const refundLock = refunds.length ? {
    text: [
      paidBack && `${paidBackText(sqlite, document, paidBack)}.`,
      idle.length && `${shortList(idle.map((refund) => `${refund.number} (${statusLabel(refund.status).toLowerCase()})`))} still name${idle.length === 1 ? "s" : ""} ${number}.`,
      `Delete the refund${refunds.length === 1 ? "" : "s"} first.`,
    ].filter(Boolean).join(" "),
    links: refunds,
  } : null;
  // A void one is out of the books already: no month and no bank holds it.
  if (status === "void") return refundLock;
  if (refundLock) return refundLock;
  const reconciliation = reconciliationOfSource(sqlite, type, id);
  if (reconciliation) return { text: reconciledText(reconciliation.date), links: [{ number: "Undo that", path: `banking/accounts/${reconciliation.accountId}/reconcile?reconciliationId=${reconciliation.id}` }] };
  const counted = countedAsPaidText(sqlite, type, id);
  return counted ? { text: counted } : null;
}

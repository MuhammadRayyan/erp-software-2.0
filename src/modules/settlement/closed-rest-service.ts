import "server-only";

import type Database from "better-sqlite3";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { getCurrency } from "@/modules/currency/currency";
import { LinkedError, type DocumentLink } from "@/lib/document-links";
import { closedPeriodText } from "@/modules/accounting/services/financial-lock-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import type { CloseAs } from "./closed-rest";
import { restMessage } from "./closed-words";
import { formatMinor, ownNoteCreditMinor, sideSql, sourceSql, type PartySide } from "./credit-sources";
import { coverWithSourceNotes } from "./note-credit";
import { getOpenState, updateSettlement, type SettlementConfig } from "./settlement-service";

/**
 * What becomes of a closed rest when its invoice asks for less later: it is
 * credited, cancelled, lowered or voided. A rest that wasn't worth chasing never
 * came, so it goes back before anybody gets a credit for it: the receipt is
 * written again as if that part had stayed open. A bank charge stays: the
 * customer paid it and the bank kept it, so it is the customer's credit like the
 * rest of the money, and a cost of the business.
 */

export type RestOnDocument = { paymentId: string; number: string; date: string; as: CloseAs; minor: number };

/** The closed rests of a posted invoice, the latest first. */
export function closedRestsOn(sqlite: Database.Database, side: PartySide, documentId: string): RestOnDocument[] {
  const t = sideSql[side];
  return sqlite.prepare(`
    SELECT id AS paymentId, ${t.paymentNumberColumn} AS number, date, closed_as AS "as", closed_minor AS minor FROM ${t.paymentTable}
    WHERE closed_document_id = ? AND closed_minor > 0 AND document_status = 'posted' ORDER BY date DESC, created_at DESC, rowid DESC
  `).all(documentId) as RestOnDocument[];
}

/** A rest closed in a month that is closed itself can't be taken back; null when every one can. */
export function restInClosedMonth(sqlite: Database.Database, side: PartySide, rests: readonly RestOnDocument[], currencyCode: string): { message: string; links: DocumentLink[] } | null {
  const held = rests.map((rest) => ({ ...rest, closed: closedPeriodText(sqlite, rest.date) })).find((rest) => rest.closed);
  if (!held) return null;
  return {
    message: `${held.closed} ${held.number} closed ${formatMinor(sqlite, held.minor, currencyCode)} there that was never paid, and that has to be taken back with this. Open the period in Settings first.`,
    links: [linkOf(side, held.paymentId, held.number)],
  };
}

const linkOf = (side: PartySide, id: string, number: string): DocumentLink => ({ number, path: `${sideSql[side].module}/${side === "customer" ? "receipts" : "payments"}/${id}` });

/** A receipt or payment on this invoice that closed the rest of another one: all its money has to stay in use, so it can't be taken off. */
export function restElsewhere(sqlite: Database.Database, side: PartySide, documentId: string, currencyCode: string): { message: string; links: DocumentLink[] } | null {
  const t = sideSql[side];
  const row = sqlite.prepare(`
    SELECT p.id, p.${t.paymentNumberColumn} AS number, p.closed_minor AS minor FROM ${t.paymentAllocationTable} a INNER JOIN ${t.paymentTable} p ON p.id = a.${t.paymentAllocationColumn}
    WHERE a.${t.allocationDocumentColumn} = @id AND p.document_status = 'posted' AND p.closed_minor > 0 AND p.closed_document_id <> @id LIMIT 1
  `).get({ id: documentId }) as { id: string; number: string; minor: number } | undefined;
  return row ? { message: restMessage(row.number, formatMinor(sqlite, row.minor, currencyCode)), links: [linkOf(side, row.id, row.number)] } : null;
}

/**
 * Takes back what is closed of an invoice beyond what it still asks for, after
 * a note, a lower total: until neither the invoice is paid too much nor one of
 * its own notes holds a credit for money that never came. `all`: every closed
 * rest, for an invoice that is voided, or all that these receipts or payments
 * closed. `charges`: of a lowered invoice, a bank charge as well, after the
 * small differences and only as far as it is too much. Runs in the caller's
 * transaction, once the change is in.
 */
export function takeBackClosedRests(businessId: string, userId: string, sqlite: Database.Database, config: SettlementConfig, documentId: string, options: { all?: boolean | readonly string[]; charges?: boolean } = {}) {
  const side = config.partyType;
  const rests = closedRestsOn(sqlite, side, documentId).filter((rest) => (Array.isArray(options.all) ? options.all.includes(rest.paymentId) : options.all || options.charges || rest.as === "write_off")).sort((a, b) => Number(a.as === "bank_charge") - Number(b.as === "bank_charge"));
  if (!rests.length) return;
  const t = sideSql[side];
  const { number, currencyCode } = sqlite.prepare(`SELECT ${t.documentNumberColumn} AS number, currency_code AS currencyCode FROM ${t.documentTable} WHERE id = ?`).get(documentId) as { number: string; currencyCode: string };
  let tooMuch = options.all ? Infinity : Math.max(0, -getOpenState(sqlite, config, documentId).foreign_open_minor);
  let left = options.all ? Infinity : tooMuch + ownNoteCreditMinor(sqlite, side, documentId);
  const taken = rests.flatMap((rest) => {
    const minor = Math.min(options.all || rest.as === "write_off" ? left : tooMuch, rest.minor);
    left -= minor;
    tooMuch = Math.max(0, tooMuch - minor);
    return minor > 0 ? [{ ...rest, takenMinor: minor }] : [];
  });
  if (!taken.length) return;
  const closedMonth = restInClosedMonth(sqlite, side, taken, currencyCode);
  if (closedMonth) throw new LinkedError(closedMonth.message, closedMonth.links);

  for (const rest of taken) {
    const keptMinor = rest.minor - rest.takenMinor;
    writeRestAgain(sqlite, config, documentId, rest, { closedMinor: keptMinor });
    recordActivity(businessId, {
      userId, action: "updated", entityType: t.paymentEntityType, entityId: rest.paymentId, entityNumber: rest.number,
      summary: `Took back ${formatMinor(sqlite, rest.takenMinor, currencyCode)} of ${number} that ${rest.number} had closed without money`,
      details: { documentId, takenBackMinor: rest.takenMinor, closedMinor: keptMinor, currency: currencyCode }, sqlite,
    });
  }
  coverWithSourceNotes(businessId, userId, sqlite, config, [documentId]);
}

/**
 * Writes a receipt or payment that closed a rest of this document again: with
 * `closedMinor` of it still closed, and `offMinor` less of its money on the
 * document, which stays unused.
 */
export function writeRestAgain(sqlite: Database.Database, config: SettlementConfig, documentId: string, rest: RestOnDocument, to: { closedMinor: number; offMinor?: number }) {
  const side = config.partyType;
  const t = sideSql[side];
  const share = sourceSql(side, "payment");
  const { currencyCode } = sqlite.prepare(`SELECT currency_code AS currencyCode FROM ${t.paymentTable} WHERE id = ?`).get(rest.paymentId) as { currencyCode: string };
  const minorUnit = getCurrency(sqlite, currencyCode, false).minor_unit;
  const payment = sqlite.prepare(`SELECT ${t.partyColumn} AS partyId, date, bank_account_id AS bankAccountId, amount_minor AS amountMinor, reference, description FROM ${t.paymentTable} WHERE id = ?`)
    .get(rest.paymentId) as { partyId: string; date: string; bankAccountId: string; amountMinor: number; reference: string | null; description: string | null };
  const shares = sqlite.prepare(`SELECT a.${t.allocationDocumentColumn} AS invoiceId, ${share.allocationForeignExpr} AS minor FROM ${share.allocationTable} a WHERE a.${share.allocationColumn} = ? ORDER BY a.rowid`)
    .all(rest.paymentId) as { invoiceId: string; minor: number }[];
  updateSettlement(sqlite, config, rest.paymentId, {
    [side === "customer" ? "customerId" : "supplierId"]: payment.partyId,
    date: payment.date, bankAccountId: payment.bankAccountId, amount: minorToCurrencyInput(payment.amountMinor, minorUnit), currencyCode,
    reference: payment.reference ?? "", description: payment.description ?? "",
    allocations: shares.map(({ invoiceId, minor }) => ({ invoiceId, amount: minorToCurrencyInput(minor - (invoiceId === documentId ? rest.minor + (to.offMinor ?? 0) : 0), minorUnit) })),
    closeAs: to.closedMinor > 0 ? rest.as : "", closeMostMinor: to.closedMinor,
  });
}

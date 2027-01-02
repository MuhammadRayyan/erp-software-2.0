import "server-only";

import type Database from "better-sqlite3";
import { moneyText } from "@/core/format";
import { andList } from "@/lib/and-list";
import { LinkedError } from "@/lib/document-links";
import { assertDateNotLocked, isDateLocked } from "@/modules/accounting/services/financial-lock-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { getCurrency } from "@/modules/currency/currency";
import { closedRestsOn, restElsewhere, takeBackClosedRests, writeRestAgain } from "./closed-rest-service";
import { listDocumentShares, sideSql, type CreditSourceKind, type PartySide } from "./credit-sources";
import { applyPartyCredit, removeCreditAllocation } from "./party-credit-service";
import { chequeLock, paidBackOf } from "./settlement-edit-lock";
import { getOpenState, updateSettlement, type SettlementConfig } from "./settlement-service";

/**
 * A paid invoice or purchase invoice that is edited: its money makes room.
 *  - Lower than what is paid: the newest payment's part gets shorter, then the
 *    one before; the rest stays unused with the customer or supplier. A bank
 *    charge stays on the invoice, as when it is cancelled: the customer paid
 *    it. Only an invoice that asks for no more than the charge lets it go.
 *  - For somebody else: a payment that was only for this invoice may move
 *    along; any other comes off and stays unused where it is.
 * The money comes off before the invoice changes, so that every share keeps the
 * value it was booked at, and what still fits goes back on afterwards. Both in
 * the transaction of the save.
 */

type Sqlite = Database.Database;
type Put = { kind: CreditSourceKind; sourceId: string; amountMinor: number };
type Moved = { paymentId: string; number: string; row: PaymentRow; /** Of its own money. */ shareMinor: number };
type PaymentRow = { date: string; bankAccountId: string; amountMinor: number; reference: string | null; description: string | null; closeAs: "" | "bank_charge" | "write_off"; closedMinor: number };
export type RoomMade = { back: Put[]; moved: Moved[]; /** What was on it, in money. */ settledMinor: number };

/** Receipts or payments that paid this document and nothing else, and can go to somebody else with it. */
export function paymentsOnlyFor(sqlite: Sqlite, side: PartySide, documentId: string): { id: string; number: string }[] {
  const t = sideSql[side];
  const type = side === "customer" ? "receipt" : "supplier_payment";
  const rows = sqlite.prepare(`
    SELECT p.id, p.${t.paymentNumberColumn} AS number, p.date FROM ${t.paymentTable} p
    WHERE p.document_status = 'posted' AND EXISTS (SELECT 1 FROM ${t.paymentAllocationTable} a WHERE a.${t.paymentAllocationColumn} = p.id AND a.${t.allocationDocumentColumn} = @id)
      AND NOT EXISTS (SELECT 1 FROM ${t.paymentAllocationTable} a WHERE a.${t.paymentAllocationColumn} = p.id AND a.${t.allocationDocumentColumn} <> @id)
    ORDER BY p.date, p.rowid
  `).all({ id: documentId }) as { id: string; number: string; date: string }[];
  return rows.filter((row) => !isDateLocked(sqlite, row.date) && !paidBackOf(sqlite, side, row.id) && !chequeLock(sqlite, type, row.id)).map(({ id, number }) => ({ id, number }));
}

const paymentRow = (sqlite: Sqlite, side: PartySide, id: string) =>
  sqlite.prepare(`SELECT date, bank_account_id AS bankAccountId, amount_minor AS amountMinor, reference, description, COALESCE(closed_as, '') AS closeAs, closed_minor AS closedMinor FROM ${sideSql[side].paymentTable} WHERE id = ?`).get(id) as PaymentRow;

function writeAgain(sqlite: Sqlite, config: SettlementConfig, paymentId: string, row: PaymentRow, to: { partyId: string; currencyCode: string; shares: { invoiceId: string; amount: string }[]; closeAs: PaymentRow["closeAs"] }) {
  const [share] = to.shares;
  const minorUnit = getCurrency(sqlite, to.currencyCode, false).minor_unit;
  updateSettlement(sqlite, config, paymentId, {
    [config.partyType === "customer" ? "customerId" : "supplierId"]: to.partyId,
    date: row.date, bankAccountId: row.bankAccountId, amount: minorToCurrencyInput(row.amountMinor, minorUnit), currencyCode: to.currencyCode,
    reference: row.reference ?? "", description: row.description ?? "", allocations: to.shares, closeAs: to.closeAs,
    // No more than was closed before, also when the invoice asks for more now.
    ...(share && to.closeAs ? { closeMostMinor: row.closedMinor, ...(to.closeAs === "bank_charge" ? { keptCharge: { documentId: share.invoiceId, minor: row.closedMinor } } : {}) } : {}),
  });
}

/** Before the document changes: takes off what it will have no room for. Null when all of it still fits. */
export function makeRoom(businessId: string, userId: string, sqlite: Sqlite, config: SettlementConfig, document: { id: string; partyId: string; currencyCode: string; totalMinor: number }, change: { totalMinor: number; partyChanged: boolean; move: boolean }): RoomMade | null {
  const side = config.partyType;
  const settled = () => document.totalMinor - getOpenState(sqlite, config, document.id).foreign_open_minor;
  const wantedMinor = change.partyChanged ? 0 : change.totalMinor;
  const settledMinor = settled();
  if (settledMinor <= wantedMinor) return null;

  // A small difference was never paid: it goes first, after the save (takeBackClosedRests), when no more than that is too much.
  const rests = closedRestsOn(sqlite, side, document.id);
  const neverPaid = rests.filter((rest) => rest.as === "write_off");
  const neverPaidMinor = neverPaid.reduce((sum, rest) => sum + rest.minor, 0);
  if (!change.partyChanged && settledMinor - wantedMinor <= neverPaidMinor) return null;

  const moved = change.partyChanged && change.move ? paymentsOnlyFor(sqlite, side, document.id).map(({ id, number }): Moved => {
    const row = paymentRow(sqlite, side, id);
    const shareMinor = listDocumentShares(sqlite, side, document.id).filter((share) => share.kind === "payment" && share.sourceId === id).reduce((sum, share) => sum + share.amountMinor, 0) - row.closedMinor;
    writeAgain(sqlite, config, id, row, { partyId: document.partyId, currencyCode: document.currencyCode, shares: [], closeAs: "" });
    return { paymentId: id, number, row, shareMinor };
  }) : [];
  // A bank charge stays while some of the money it came with does; else that one goes back too.
  let tooMuchMinor = settledMinor - wantedMinor - neverPaidMinor;
  const charged = new Map(rests.filter((rest) => rest.as === "bank_charge" && !change.partyChanged).map((rest) => [rest.paymentId, rest]));
  for (const share of listDocumentShares(sqlite, side, document.id)) {
    if (tooMuchMinor <= 0) break;
    if (share.own || share.held) continue;
    const charge = share.kind === "payment" ? charged.get(share.sourceId) : undefined;
    if (charge && tooMuchMinor >= share.amountMinor - charge.minor) charged.delete(share.sourceId);
    tooMuchMinor -= share.amountMinor - (neverPaid.find((rest) => share.kind === "payment" && rest.paymentId === share.sourceId)?.minor ?? 0);
  }
  const goBack = closedRestsOn(sqlite, side, document.id).filter((rest) => !charged.has(rest.paymentId));
  if (goBack.length) takeBackClosedRests(businessId, userId, sqlite, config, document.id, { all: goBack.map((rest) => rest.paymentId) });
  // What nobody paid, or only counts as paid while it stands on an invoice.
  const lostMinor = neverPaidMinor + goBack.reduce((sum, rest) => sum + (rest.as === "bank_charge" ? rest.minor : 0), 0);

  const back: Put[] = [];
  let elsewhere: ReturnType<typeof restElsewhere> = null;
  for (const share of listDocumentShares(sqlite, side, document.id)) {
    if (settled() <= wantedMinor) break;
    if (share.own) continue;
    const charge = share.kind === "payment" ? charged.get(share.sourceId) : undefined;
    if (charge) {
      assertDateNotLocked(sqlite, charge.date, "Removing an allocation");
      writeRestAgain(sqlite, config, document.id, charge, { closedMinor: charge.minor, offMinor: settled() - wantedMinor });
      continue;
    }
    if (share.held) { elsewhere ??= restElsewhere(sqlite, side, document.id, document.currencyCode); continue; }
    removeCreditAllocation(businessId, userId, side, share.kind, share.allocationId);
    if (!change.partyChanged) back.push({ kind: share.kind, sourceId: share.sourceId, amountMinor: Math.min(share.amountMinor, Math.max(0, wantedMinor - settled())) });
  }
  if (settled() > wantedMinor) {
    if (elsewhere) throw new LinkedError(elsewhere.message, elsewhere.links);
    throw new Error(`The total can't be lower than ${moneyText(settled(), document.currencyCode, getCurrency(sqlite, document.currencyCode, false).minor_unit)}: that much is credited.`);
  }
  return { back: back.filter((put) => put.amountMinor > 0), moved, settledMinor: settledMinor - lostMinor };
}

/** After the document is saved: puts back what fits, and says what became of the money. */
export function putBack(businessId: string, userId: string, sqlite: Sqlite, config: SettlementConfig, room: RoomMade | null, document: { id: string; number: string; partyId: string; currencyCode: string; totalMinor: number }): string | null {
  if (!room) return null;
  const side = config.partyType;
  const t = sideSql[side];
  const minorUnit = getCurrency(sqlite, document.currencyCode, false).minor_unit;
  const openMinor = () => Math.max(0, getOpenState(sqlite, config, document.id).foreign_open_minor);
  for (const put of room.back) {
    const amountMinor = Math.min(put.amountMinor, openMinor());
    if (amountMinor > 0) applyPartyCredit(businessId, userId, side, { sourceKind: put.kind, sourceId: put.sourceId, documentId: document.id, amount: minorToCurrencyInput(amountMinor, minorUnit) });
  }
  const nameOf = sqlite.prepare(`SELECT name FROM ${side === "customer" ? "customers" : "suppliers"} WHERE id = ?`).pluck();
  for (const { paymentId, number, row, shareMinor } of room.moved) {
    // The money it brought, and as much of a closed rest as the invoice still asks for. A bank charge comes first: the customer paid it.
    const chargeMinor = row.closeAs === "bank_charge" && openMinor() > row.closedMinor ? row.closedMinor : 0;
    const shareOfMoney = Math.min(row.amountMinor, shareMinor, openMinor() - chargeMinor);
    writeAgain(sqlite, config, paymentId, row, {
      partyId: document.partyId, currencyCode: document.currencyCode,
      shares: shareOfMoney > 0 ? [{ invoiceId: document.id, amount: minorToCurrencyInput(shareOfMoney, minorUnit) }] : [],
      closeAs: chargeMinor || (shareOfMoney === row.amountMinor && openMinor() > shareOfMoney) ? row.closeAs : "",
    });
    recordActivity(businessId, {
      userId, action: "updated", entityType: t.paymentEntityType, entityId: paymentId, entityNumber: number,
      summary: `Moved ${number} to ${String(nameOf.get(document.partyId))} with ${document.number}`, details: { documentId: document.id, partyId: document.partyId }, sqlite,
    });
  }
  const onItMinor = document.totalMinor - openMinor();
  const freeMinor = room.settledMinor - Math.min(room.settledMinor, onItMinor);
  return [
    room.moved.length ? `${andList(room.moved.map((entry) => entry.number))} moved along` : null,
    freeMinor > 0 ? `${moneyText(freeMinor, document.currencyCode, minorUnit)} is unused now` : null,
  ].filter(Boolean).join(". ") || null;
}


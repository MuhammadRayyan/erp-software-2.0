import "server-only";

import type Database from "better-sqlite3";
import { getBusinessTodayIso } from "@/core/format";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { amountOff } from "@/modules/accounting/calculations/note-part";
import { getCurrency } from "@/modules/currency/currency";
import { carryHeaderFields, carryLineFields } from "@/modules/custom-fields/carry-custom-fields";
import type { DebitNoteInput } from "@/modules/debit-notes/debit-note-input";
import { saveDebitNote } from "@/modules/debit-notes/debit-note-service";
import { draftNoteOn } from "@/modules/documents/engine/invoice-notes";
import { noteStart, restUnclear } from "@/modules/documents/engine/note-rest";
import { loadInvoice, noteObstacle, SIDES } from "./cancel-or-correct";

type Sqlite = Database.Database;
const latest = (a: string, b: string) => (a > b ? a : b);

function openOn(sqlite: Sqlite, billId: string, totalMinor: number) {
  const settled = sqlite.prepare(`SELECT
      (SELECT COALESCE(SUM(COALESCE(a.foreign_amount_allocated, a.amount_minor)), 0) FROM supplier_payment_allocations a INNER JOIN supplier_payments p ON p.id = a.payment_id AND p.document_status = 'posted' WHERE a.purchase_invoice_id = @bill)
    + (SELECT COALESCE(SUM(a.amount_minor), 0) FROM debit_note_allocations a INNER JOIN debit_notes n ON n.id = a.debit_note_id AND n.document_status = 'posted' WHERE a.purchase_invoice_id = @bill)`).pluck().get({ bill: billId }) as number;
  return totalMinor - settled;
}

/** A debit note over an amount, VAT included, for money a supplier sent back on a paid bill (settlement/supplier-receipt-service.ts). */
export function postAmountOffBill(businessId: string, userId: string, sqlite: Sqlite, billId: string, amount: string): string {
  assertMutationPermission(businessId, userId, "purchases", "post");
  const { notes, note } = SIDES.purchases;
  const bill = loadInvoice(sqlite, "purchases", billId);
  if (bill.status !== "posted") throw new Error("Choose a posted purchase invoice.");
  if (openOn(sqlite, billId, bill.totalMinor) > 0) throw new Error(`${bill.number} isn't paid in full, so nothing of it can come back. Choose another.`);
  const start = noteStart(sqlite, notes, billId);
  if (new Set(start.lines.map((line) => line.taxCodeId)).size > 1) throw new Error(`${bill.number} has more than one VAT rate. Make a ${note} for it.`);
  const obstacle = draftNoteOn(sqlite, notes, billId) ?? noteObstacle(businessId, userId, sqlite, "purchases", bill, true);
  if (obstacle) throw new Error(obstacle.message);
  if (!start.complete) throw new Error(restUnclear(note));
  if (!start.lines.every((line) => line.accountId)) throw new Error(`Make a new ${note} and choose its accounts.`);
  const header = sqlite.prepare("SELECT project_id AS projectId, exchange_rate_to_base AS rate, NULLIF(supplier_invoice_number, '') AS reference FROM purchase_invoices WHERE id = ?")
    .get(billId) as { projectId: string | null; rate: string; reference: string | null };
  const part = amountOff(start, amount, getCurrency(sqlite, bill.currencyCode, false).minor_unit, `Money back, ${header.reference ?? bill.number}`);
  if (!part.lines.length) throw new Error("Amount must be greater than zero.");
  const today = getBusinessTodayIso();
  const id = saveDebitNote(businessId, userId, {
    currencyCode: bill.currencyCode, exchangeRateToBase: header.rate, exchangeRateDate: bill.exchangeRateDate, exchangeRateSource: bill.exchangeRateSource,
    projectId: header.projectId ?? "", amountsIncludeTax: part.amountsIncludeTax, documentDiscountType: part.documentDiscountType, documentDiscountValue: part.documentDiscountValue,
    // Never before the bill it takes from.
    date: latest(today, bill.invoiceDate), taxDate: latest(today, bill.taxDate),
    supplierId: bill.partyId, purchaseInvoiceId: billId, reference: "",
    lines: carryLineFields(businessId, userId, "debit_note_line", part.lines).map(({ accountId, ...line }) => ({ ...line, expenseAccountId: accountId })),
  } as DebitNoteInput, "post");
  carryHeaderFields(businessId, userId, { documentType: "debit-note", documentId: id }, [{ documentType: "purchase-invoice", documentId: billId }]);
  return id;
}

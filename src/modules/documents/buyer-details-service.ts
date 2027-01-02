import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { assertSavePermission } from "@/core/permissions/mutation-permissions";
import { bringBuyerUpToDate, buyerCanBeUpdated, logBuyerDetails, type BuyerSource } from "@/modules/documents/engine/buyer-details";
import { assertSourceMutable, sourceLockReason } from "@/modules/documents/source-mutability";
import { recordEInvoiceAtPosting } from "@/modules/einvoicing/outbox/document-service";
import { renameTaxEntryParty } from "@/modules/tax/tax-entry-service";

/** The customer has other details now than this posted document, and it can still take them over: its page offers it. */
export function customerDetailsChanged(businessId: string, userId: string, source: BuyerSource, id: string): boolean {
  const { sqlite } = getBusinessDb(businessId, userId);
  return buyerCanBeUpdated(sqlite, source, id) && sourceLockReason(sqlite, source, id, "fiscal", businessId) === null;
}

/** "Use the new ones": the customer's present name, TRN and address on the paper, and with them on the e-invoice. It takes the same rights as Edit and Save. */
export function takeCustomerDetails(businessId: string, userId: string, source: BuyerSource, id: string) {
  assertSavePermission(businessId, userId, "sales", id, "post");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    assertSourceMutable(sqlite, source, id, "fiscal", { businessId, userId });
    if (!buyerCanBeUpdated(sqlite, source, id)) throw new Error("There is nothing to change on it any more. Reload the page.");
    const taken = bringBuyerUpToDate(sqlite, source, id, true);
    if (!taken?.changed) return;
    renameTaxEntryParty(sqlite, source, id, taken.buyer.legalName);
    const number = sqlite.prepare(source === "sales_invoice" ? "SELECT invoice_number FROM sales_invoices WHERE id = ?" : "SELECT credit_note_number FROM sales_credit_notes WHERE id = ?").pluck().get(id) as string;
    logBuyerDetails(sqlite, businessId, { userId }, source, id, number);
    recordEInvoiceAtPosting(sqlite, { businessId, userId, sourceType: source, sourceId: id, reason: "amended" });
  }).immediate();
}

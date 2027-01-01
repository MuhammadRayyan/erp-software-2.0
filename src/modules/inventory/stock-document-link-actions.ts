"use server";

import { requirePermission } from "@/core/permissions/require-module";
import { actionErrorMessage } from "@/lib/action-result";
import { getStockDocumentLinks } from "./stock-document-form-data";
import type { StockDocumentKind, StockDocumentLinks } from "./stock-document-form";

/** Quotes, orders and invoices of a customer or supplier, for the form of a delivery note or goods receipt when another one is chosen. */
export async function stockDocumentLinksAction(businessId: string, kind: StockDocumentKind, partyId: string): Promise<{ links?: StockDocumentLinks; error?: string }> {
  try {
    if (kind !== "delivery-note" && kind !== "goods-receipt") throw new Error("Choose a customer or supplier.");
    const { user } = await requirePermission(businessId, kind === "delivery-note" ? "delivery-notes" : "goods-receipts", "view");
    return { links: getStockDocumentLinks(kind, businessId, user.id, String(partyId)) };
  } catch (error) {
    return { error: actionErrorMessage(error, "The documents could not be read.") };
  }
}

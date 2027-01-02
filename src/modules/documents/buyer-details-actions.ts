"use server";

import { requireSavePermission } from "@/core/permissions/require-module";
import { actionErrorMessage, revalidateBusinessDocument } from "@/modules/documents/engine/document-action-helpers";
import { takeCustomerDetails } from "./buyer-details-service";

export async function takeCustomerDetailsAction(businessId: string, source: "sales_invoice" | "sales_credit_note", id: string): Promise<{ error?: string }> {
  try {
    if (source !== "sales_invoice" && source !== "sales_credit_note") throw new Error("Only sales invoices and credit notes carry the customer's details.");
    const { user } = await requireSavePermission(businessId, "sales", id, "post");
    takeCustomerDetails(businessId, user.id, source, id);
    revalidateBusinessDocument(businessId, source === "sales_invoice" ? "sales/invoices" : "sales/credit-notes", [id]);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The customer's details could not be taken over. Try again.") };
  }
}

"use server";

import { requirePermission } from "@/core/permissions/require-module";
import { getCustomerAccountingSummary } from "@/modules/reports/customer-statement-service";

/** What a customer owes in the business's currency, as "Outstanding" on their page. Null when it can't be told. */
export async function customerOwesAction(businessId: string, customerId: string): Promise<number | null> {
  try {
    const { user } = await requirePermission(businessId, "sales", "view");
    return getCustomerAccountingSummary(businessId, user.id, customerId).outstandingMinor;
  } catch {
    return null;
  }
}

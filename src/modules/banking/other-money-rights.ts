import { getBusinessDb } from "@/core/db/business";
import type { PermissionScope } from "@/core/permissions/module-access";

/** Whose right other money takes: Banking's; an expense also Purchases', to enter one and for those one entered oneself. */
export function otherMoneyScope(businessId: string, userId: string, type: "money_in" | "money_out", transactionId?: string | null): PermissionScope {
  if (type !== "money_out") return "banking";
  if (!transactionId) return "expenses";
  return getBusinessDb(businessId, userId).sqlite.prepare("SELECT 1 FROM bank_transactions WHERE id = ? AND type = 'money_out' AND created_by = ?").get(transactionId, userId) ? "expenses" : "banking";
}

/** The same for one that is there already, read from its own type. */
export const scopeOfOtherMoney = (businessId: string, userId: string, transactionId: string) => otherMoneyScope(businessId, userId, "money_out", transactionId);

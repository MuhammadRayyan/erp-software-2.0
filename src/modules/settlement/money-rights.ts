import "server-only";

import { MONEY_FORM_KINDS, moneyKindLabel, type MoneyFormKind, type MoneyListName } from "@/components/documents/settlement-document-config";
import type { PermissionScope } from "@/core/permissions/module-access";
import { hasActionPermission, type BusinessAccess } from "@/core/permissions/permissions";
import { approvalLimit } from "@/modules/approvals/approval-policy";

/** Whom each list's new form can be for, in the order they are offered (their forms: `money-form-page.tsx`). */
const OFFERED: Record<MoneyListName, MoneyFormKind[]> = {
  receipts: ["customer", "supplier", "employee", "other"],
  payments: ["supplier", "customer", "employee", "other"],
};

/**
 * What this person may record as a new receipt or payment, for the button on
 * the list and for the form alike, and the right they miss for the rest.
 * Receipts, payments and refunds are posted as they are saved, or sent for
 * approval; other money and salaries can be kept as a draft.
 */
export function moneyKinds(businessId: string, userId: string, access: BusinessAccess, list: MoneyListName) {
  const offered = OFFERED[list].map((value) => {
    const found = MONEY_FORM_KINDS.find((entry) => entry.value === value)!;
    // Who buys may enter an expense.
    const kind = { ...found, module: (value === "other" && list === "payments" ? "expenses" : found.module) as PermissionScope };
    const may = (action: "create" | "post") => hasActionPermission(businessId, userId, kind.module, action);
    let missing: "create" | "post" | null = null;
    if (value === "employee" && list === "receipts") {
      // Payroll has no approval queue: a repayment takes the right to post, of someone who may post it alone.
      if (!may("post") || approvalLimit(businessId, userId, "receipt") === 0) missing = "post";
    } else if (!may("create")) missing = "create";
    else if ((value === "customer" || value === "supplier") && !access.requiresApproval && !may("post")) missing = "post";
    // Of a module the person works in, the kind is shown greyed: hidden, a customer's money would end up as other income.
    const greyed = missing === "post" && value !== "employee" && hasActionPermission(businessId, userId, kind.module, "view");
    return { ...kind, label: moneyKindLabel(list, kind), missing, greyed };
  });
  return { offered, allowed: offered.filter((kind) => !kind.missing) };
}

/** The right to name when none of `kinds` may be recorded: what is missing in the modules the person works in. */
export function missingMoneyRight(businessId: string, userId: string, kinds: ReturnType<typeof moneyKinds>["offered"]) {
  const theirs = kinds.filter((kind) => hasActionPermission(businessId, userId, kind.module, "view"));
  const [action, blocked] = theirs.some((kind) => kind.missing === "post") ? ["post", theirs.filter((kind) => kind.missing === "post")] as const : ["create", theirs] as const;
  return { action, module: [...new Set((blocked.length ? blocked : kinds).map((kind) => kind.module))].join(",") };
}

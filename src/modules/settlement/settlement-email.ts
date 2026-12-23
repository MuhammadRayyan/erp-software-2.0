import "server-only";

import { formatMoney, getBusinessTodayIso } from "@/core/format";
import { hasActionPermission } from "@/core/permissions/permissions";
import { buildDocumentEmailContext, buildDocumentEmailDefaults, type DocumentEmailDefaults } from "@/modules/email/email-defaults";
import { getCustomerStatement } from "@/modules/reports/customer-statement-service";
import { getSupplierStatement } from "@/modules/reports/supplier-statement-service";

type SettlementForEmail = { number: string; date: string; status: string; amountMinor: number; currencyCode: string; partyId: string; partyName: string; partyEmail: string | null };

/**
 * The email window's fields for a receipt (to the customer) or a payment (to
 * the supplier), or undefined when it can't be emailed: its message says the
 * money was received or paid, so only a posted one can. {{balance_due}} is
 * the party's account balance today in the document's currency.
 */
export function getSettlementEmailDefaults(
  businessId: string,
  userId: string,
  businessName: string,
  kind: "receipt" | "supplier-payment",
  document: SettlementForEmail,
): DocumentEmailDefaults | undefined {
  if (document.status !== "posted" || !hasActionPermission(businessId, userId, kind === "receipt" ? "sales" : "purchases", "export")) return undefined;
  const { currencyCode } = document;
  const statement = kind === "receipt" ? getCustomerStatement : getSupplierStatement;
  const balanceMinor = statement(businessId, userId, document.partyId, { toDate: getBusinessTodayIso(), currencyCode }).at(-1)?.balanceMinor ?? 0;
  const to = document.partyEmail ?? "";
  const context = {
    ...buildDocumentEmailContext(businessName, kind === "receipt" ? "Receipt" : "Payment", {
      currencyCode,
      documentNumber: document.number,
      documentDate: document.date,
      dueDate: "-",
      partyName: document.partyName,
      totalMinor: document.amountMinor,
    }, to),
    balance: `${formatMoney(Math.abs(balanceMinor), currencyCode)}${balanceMinor < 0 ? " in credit" : ""}`,
  };
  return buildDocumentEmailDefaults(context, to, { businessId, userId, templateType: kind });
}

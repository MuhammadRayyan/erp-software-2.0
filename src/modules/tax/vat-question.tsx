import { getBusinessAccess, hasActionPermission } from "@/core/permissions/permissions";
import { getBusinessDb } from "@/core/db/business";
import { vatAnswered } from "./vat-answer";
import { VatQuestionCallout } from "./vat-question-callout";

/** "Is your business registered for VAT?" on new documents and the Tax page, until an administrator has answered. */
export function VatQuestion({ businessId, userId, onTaxPage = false }: { businessId: string; userId: string; onTaxPage?: boolean }) {
  if (vatAnswered(getBusinessDb(businessId, userId).sqlite)) return null;
  if (getBusinessAccess(businessId, userId)?.membership.role !== "administrator" || !hasActionPermission(businessId, userId, "settings", "edit")) return null;
  return <VatQuestionCallout businessId={businessId} onTaxPage={onTaxPage} />;
}

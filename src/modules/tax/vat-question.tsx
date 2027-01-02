import { Callout } from "@/components/ui/callout";
import { getBusinessAccess, hasActionPermission } from "@/core/permissions/permissions";
import { getBusinessDb } from "@/core/db/business";
import { vatAnswered } from "./vat-answer";
import { VatQuestionCallout } from "./vat-question-callout";

/** "Is your business registered for VAT?" on new documents and the Tax page, until an administrator has answered. Everybody else is told whom to ask. */
export function VatQuestion({ businessId, userId, onTaxPage = false }: { businessId: string; userId: string; onTaxPage?: boolean }) {
  if (vatAnswered(getBusinessDb(businessId, userId).sqlite)) return null;
  if (getBusinessAccess(businessId, userId)?.membership.role !== "administrator" || !hasActionPermission(businessId, userId, "settings", "edit")) {
    return <Callout tone="warning" className="mb-5">Nobody has said yet whether this business is registered for VAT. Ask an administrator.</Callout>;
  }
  return <VatQuestionCallout businessId={businessId} onTaxPage={onTaxPage} />;
}

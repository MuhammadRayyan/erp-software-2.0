import { Callout } from "@/components/ui/callout";
import { DetourLink } from "@/components/detour-link";
import { formatDate } from "@/core/format";
import { listTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { getTaxSettings } from "./tax-settings-service";
import { vatRegisteredOn } from "./vat-registration";

/** On a document that charges VAT (a purchase: claims it back) dated when the business isn't registered. `document`: "quote", "purchase invoice". */
export function VatChargedNotice({ businessId, userId, document, date, lines, purchases = false }: { businessId: string; userId: string; document: string; date: string; lines: readonly { taxCodeId: string; taxAmountMinor: number }[]; purchases?: boolean }) {
  const taxed = lines.filter((line) => line.taxAmountMinor > 0).map((line) => line.taxCodeId);
  if (!taxed.length) return null;
  if (purchases && !listTaxCodes(businessId, userId).some((code) => code.isRecoverable && taxed.includes(code.id))) return null;
  const { vatRegistered, vatRegistrationEffectiveDate: effectiveDate, vatDeregistrationDate: deregistrationDate } = getTaxSettings(businessId, userId);
  if (vatRegisteredOn({ vatRegistered, effectiveDate, deregistrationDate }, date)) return null;
  const when = effectiveDate && date < effectiveDate ? `is dated before your VAT registration (${formatDate(effectiveDate)})`
    : deregistrationDate && date >= deregistrationDate ? `is dated after your VAT registration ended (${formatDate(deregistrationDate)})` : "the business is not registered for VAT";
  const what = `This ${document} ${purchases ? "claims VAT back" : "charges VAT"}`;
  return (
    <Callout tone="warning" className="mb-5">
      {what}, but {when.startsWith("is ") ? "it " : ""}{when}. Use the tax code No VAT, or check <DetourLink href={`/b/${businessId}/settings/tax`} className="font-medium text-primary hover:underline">Settings → Tax</DetourLink>.
    </Callout>
  );
}

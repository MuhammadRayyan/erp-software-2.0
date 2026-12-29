import { DetourLink } from "@/components/detour-link";
import { Callout } from "@/components/ui/callout";
import { listTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { getTaxSettings } from "./tax-settings-service";
import { vatRegisteredOn } from "./vat-registration";

/** The suppliers named here; the rest is a number. */
const NAMED = 5;

/** "No TRN for A and B: VAT can only be claimed with a tax invoice.", each name a link to its form. */
export function MissingTrnText({ businessId, suppliers }: { businessId: string; suppliers: readonly { id: string; name: string }[] }) {
  const named = suppliers.slice(0, NAMED);
  const rest = suppliers.length - named.length;
  return (
    <>
      No TRN for {named.map(({ id, name }, index) => (
        <span key={id}>
          {index > 0 && (index === named.length - 1 && !rest ? " and " : ", ")}
          <DetourLink href={`/b/${businessId}/suppliers/${id}/edit`} className="font-medium text-primary hover:underline">{name}</DetourLink>
        </span>
      ))}{rest > 0 && ` and ${rest} more`}: VAT can only be claimed with a tax invoice.
    </>
  );
}

/** On a purchase invoice that claims 5% VAT from a supplier without a TRN. Only a notice: the paper may have one. */
export function MissingTrnNotice({ businessId, userId, supplier, date, lines }: {
  businessId: string;
  userId: string;
  supplier: { id: string; name: string; trn: string | null; countryCode: string | null };
  date: string;
  lines: readonly { taxCodeId: string; taxAmountMinor: number }[];
}) {
  if (supplier.trn?.trim() || !lines.some((line) => line.taxAmountMinor > 0)) return null;
  const claiming = new Set(listTaxCodes(businessId, userId).filter((code) => code.isRecoverable && code.vatCategory === "standard").map((code) => code.id));
  if (!lines.some((line) => line.taxAmountMinor > 0 && claiming.has(line.taxCodeId))) return null;
  // Not registered on that day: then nothing can be claimed, and `VatChargedNotice` says so.
  const { vatRegistered, vatRegistrationEffectiveDate: effectiveDate, vatDeregistrationDate: deregistrationDate } = getTaxSettings(businessId, userId);
  if (!vatRegisteredOn({ vatRegistered, effectiveDate, deregistrationDate }, date)) return null;
  return (
    <Callout tone="warning" className="mb-5">
      {supplier.countryCode && supplier.countryCode !== "AE"
        ? `UAE VAT 5% is claimed, but ${supplier.name} is abroad and has no TRN. Use Reverse Charge.`
        : <MissingTrnText businessId={businessId} suppliers={[supplier]} />}
    </Callout>
  );
}

import "server-only";

import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { taxDefaultsFrom, type TaxDefaults } from "./default-tax-code";
import { getTaxSettings } from "./tax-settings-service";
import { taxCodeUsableFor } from "./uae-vat-config";

/** What the lines of a new sales or purchase document start with. `formDefaultId`: the code set in Settings → Defaults. */
export function getTaxDefaults(businessId: string, userId: string, side: "sales" | "purchases", formDefaultId?: string): TaxDefaults {
  const settings = getTaxSettings(businessId, userId);
  const codes = getActiveTaxCodes(businessId, userId).filter((code) => code.vatCategory && taxCodeUsableFor(code, side));
  return taxDefaultsFrom(codes, side, {
    vatRegistered: settings.vatRegistered,
    effectiveDate: settings.vatRegistrationEffectiveDate,
    deregistrationDate: settings.vatDeregistrationDate,
  }, formDefaultId);
}

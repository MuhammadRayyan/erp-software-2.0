import "server-only";
import { getBusinessDb } from "@/core/db/business";
import { parseEmirate } from "@/modules/einvoicing/domain/codelists/emirates";
import { getBusinessProfile, updateBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { getSideDefaults, saveSideDefaults } from "@/modules/form-defaults/side-defaults-service";
import { getTaxSettings, updateTaxSettings } from "@/modules/tax/tax-settings-service";
import { vatAnswered } from "@/modules/tax/vat-answer";
import { businessBasicsSchema, type BusinessBasicsInput } from "./business-basics-input";

export function getBusinessBasics(businessId: string, userId: string): BusinessBasicsInput {
  const profile = getBusinessProfile(businessId, userId);
  const tax = getTaxSettings(businessId, userId);
  return {
    legalName: profile.legalName ?? "",
    addressLine1: profile.addressLine1 ?? "",
    city: profile.city ?? "",
    emirate: (tax.defaultSupplyEmirate || parseEmirate(profile.stateOrEmirate) || "") as BusinessBasicsInput["emirate"],
    vatRegistered: vatAnswered(getBusinessDb(businessId, userId).sqlite) ? (tax.vatRegistered ? "yes" : "no") : "",
    trn: tax.trn ?? "",
    // Asked, not assumed, until the business has said that it is registered.
    pricesIncludeVat: tax.vatRegistered ? (getSideDefaults(businessId, userId, "sales").amountsIncludeTax ? "yes" : "no") : "",
  };
}

/** Writes each answer where it belongs: the business details, the VAT settings and the defaults for sales. */
export function saveBusinessBasics(businessId: string, userId: string, input: BusinessBasicsInput) {
  const data = businessBasicsSchema.parse(input);
  const registered = data.vatRegistered === "yes";
  getBusinessDb(businessId, userId).sqlite.transaction(() => {
    // Without its TRN: that one is written with the VAT answer.
    updateBusinessProfile(businessId, userId, { ...getBusinessProfile(businessId, userId), taxId: undefined, legalName: data.legalName, addressLine1: data.addressLine1, city: data.city, stateOrEmirate: data.emirate });
    const tax = getTaxSettings(businessId, userId);
    updateTaxSettings(businessId, userId, {
      vatRegistered: registered,
      trn: registered ? data.trn : "",
      vatRegistrationEffectiveDate: tax.vatRegistrationEffectiveDate ?? "",
      vatDeregistrationDate: tax.vatDeregistrationDate ?? "",
      defaultSupplyEmirate: data.emirate,
    });
    if (registered) saveSideDefaults(businessId, userId, "sales", { amountsIncludeTax: data.pricesIncludeVat === "yes" });
  })();
}

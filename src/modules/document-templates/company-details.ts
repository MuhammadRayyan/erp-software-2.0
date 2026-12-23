import type { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import type { DocumentTemplateData } from "./types";

/** Your details as a document prints them, from the business profile: nothing made up when the profile lacks it. */
export type CompanyDetails = Pick<DocumentTemplateData, "companyName" | "companyAddress" | "companyEmail" | "companyPhone" | "companyWebsite" | "sellerTrn" | "logoUrl">;

/**
 * Tax documents name the supplier by its legal name (what posting freezes on
 * them, so a draft prints as its posted version will); every other document
 * uses the business's trading name.
 */
export function companyDetails(profile: ReturnType<typeof getBusinessProfile> | null | undefined, businessName: string, taxDocument = false): CompanyDetails {
  if (!profile) return { companyName: businessName };
  const names = taxDocument ? [profile.legalName, profile.tradingName] : [profile.tradingName, profile.legalName];
  return {
    companyName: names.find(Boolean) || businessName,
    companyAddress: [profile.addressLine1, profile.addressLine2, profile.city, profile.stateOrEmirate, profile.country].filter(Boolean).join(", ") || undefined,
    companyEmail: profile.email || undefined,
    companyPhone: profile.phone || undefined,
    companyWebsite: profile.website || undefined,
    sellerTrn: profile.taxId || undefined,
    logoUrl: profile.logoUrl || undefined,
  };
}

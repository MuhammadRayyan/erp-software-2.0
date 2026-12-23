import type { ReadinessIssue } from "@/modules/einvoicing/readiness/rules";

/** The page where a missing detail is filled in (`editHref`: the document itself). */
export function fixHref(businessId: string, fix: ReadinessIssue["fix"], editHref: string) {
  const base = `/b/${businessId}`;
  switch (fix.target) {
    case "customer": return fix.id ? `${base}/customers/${fix.id}/edit?section=einvoicing` : `${base}/customers`;
    case "item": return fix.id ? `${base}/inventory/items/${fix.id}/edit` : `${base}/inventory/items`;
    case "tax-code": return `${base}/settings/tax?tab=codes`;
    case "unit": return `${base}/settings/form-defaults?tab=units`;
    case "business-profile": return `${base}/settings/business-profile`;
    case "tax-settings": return `${base}/settings/tax`;
    case "einvoice-settings": return `${base}/settings/einvoicing`;
    case "bank-account": return `${base}/banking/accounts`;
    default: return editHref;
  }
}

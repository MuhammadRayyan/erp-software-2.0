import type { ReadinessFixTarget, ReadinessIssue } from "@/modules/einvoicing/readiness/rules";

/** What each kind of fix is called: the record that has to change and the link that opens it. */
export const FIX_GROUP: Record<ReadinessFixTarget, { title: string; action: string }> = {
  customer: { title: "Customer", action: "Edit customer" },
  item: { title: "Item", action: "Edit item" },
  "tax-code": { title: "Tax codes", action: "Open tax codes" },
  unit: { title: "Units of measure", action: "Open units" },
  "business-profile": { title: "Your business profile", action: "Open profile" },
  "tax-settings": { title: "Your VAT settings", action: "Open VAT settings" },
  "einvoice-settings": { title: "E-invoicing settings", action: "Open settings" },
  "bank-account": { title: "Bank account", action: "Open bank accounts" },
  document: { title: "This document", action: "Edit document" },
};

/** The page where a missing detail is filled in (`editHref`: the document itself). */
export function fixHref(businessId: string, fix: ReadinessIssue["fix"], editHref: string) {
  const base = `/b/${businessId}`;
  switch (fix.target) {
    case "customer": return fix.id ? `${base}/customers/${fix.id}/edit?section=einvoicing` : `${base}/customers`;
    case "item": return fix.id ? `${base}/inventory/items/${fix.id}/edit` : `${base}/inventory/items`;
    case "tax-code": return `${base}/settings/tax?tab=codes`;
    case "unit": return `${base}/settings/form-defaults?tab=units`;
    case "business-profile": return `${base}/settings/business-profile${fix.tab ? `?tab=${fix.tab}` : ""}`;
    case "tax-settings": return `${base}/settings/tax`;
    case "einvoice-settings": return `${base}/settings/einvoicing`;
    case "bank-account": return `${base}/banking/accounts`;
    default: return editHref;
  }
}

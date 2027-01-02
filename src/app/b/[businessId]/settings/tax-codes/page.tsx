import { redirectToSettingsTab } from "../_lib/redirect-to-tab";

/** Tax codes are a tab of VAT. */
export default function TaxCodesPage({ params }: { params: Promise<{ businessId: string }> }) {
  return redirectToSettingsTab(params, "tax", "codes");
}

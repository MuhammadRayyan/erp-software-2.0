import { redirectToSettingsTab } from "../_lib/redirect-to-tab";

/** Tax codes are a tab of Tax. */
export default function TaxCodesPage({ params }: { params: Promise<{ businessId: string }> }) {
  return redirectToSettingsTab(params, "tax", "codes");
}

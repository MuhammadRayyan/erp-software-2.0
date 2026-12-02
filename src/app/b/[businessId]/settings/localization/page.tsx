import { redirectToSettingsTab } from "../_lib/redirect-to-tab";

/** Regional formats are a tab of Business profile. */
export default function LocalizationSettingsPage({ params }: { params: Promise<{ businessId: string }> }) {
  return redirectToSettingsTab(params, "business-profile", "regional");
}

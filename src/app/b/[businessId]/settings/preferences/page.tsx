import { redirectToSettingsTab } from "../_lib/redirect-to-tab";

/** Display preferences are a tab of My account. */
export default function PreferencesSettingsPage({ params }: { params: Promise<{ businessId: string }> }) {
  return redirectToSettingsTab(params, "profile", "preferences");
}

import { redirectToSettingsTab } from "../_lib/redirect-to-tab";

/** Appearance is a tab of My account. */
export default function AppearanceSettingsPage({ params }: { params: Promise<{ businessId: string }> }) {
  return redirectToSettingsTab(params, "profile", "appearance");
}

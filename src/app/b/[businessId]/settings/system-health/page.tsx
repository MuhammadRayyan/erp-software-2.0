import { redirectToSettingsTab } from "../_lib/redirect-to-tab";

/** System health is now a tab of the Error log page (platform admins only). */
export default function SystemHealthPage({ params }: { params: Promise<{ businessId: string }> }) {
  return redirectToSettingsTab(params, "logs", "health");
}

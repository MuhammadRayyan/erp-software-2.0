import { redirectToSettingsTab } from "../_lib/redirect-to-tab";

/** Document numbering is now a tab of Document defaults. */
export default function NumberingPage({ params }: { params: Promise<{ businessId: string }> }) {
  return redirectToSettingsTab(params, "form-defaults", "numbering");
}

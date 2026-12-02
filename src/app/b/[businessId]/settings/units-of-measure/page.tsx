import { redirectToSettingsTab } from "../_lib/redirect-to-tab";

/** Units of measure are a tab of Document defaults. */
export default function UnitsOfMeasurePage({ params }: { params: Promise<{ businessId: string }> }) {
  return redirectToSettingsTab(params, "form-defaults", "units");
}

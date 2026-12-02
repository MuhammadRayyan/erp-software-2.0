import { redirectToSettingsTab } from "../_lib/redirect-to-tab";

/** Payment terms are a tab of Document defaults. */
export default function PaymentTermsPage({ params }: { params: Promise<{ businessId: string }> }) {
  return redirectToSettingsTab(params, "form-defaults", "payment-terms");
}

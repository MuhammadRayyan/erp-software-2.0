import { redirectToSettingsTab } from "../_lib/redirect-to-tab";

/** The lock date is a tab of Books setup (administrators only). */
export default function FinancialLockDatePage({ params }: { params: Promise<{ businessId: string }> }) {
  return redirectToSettingsTab(params, "opening-balances", "lock-date");
}

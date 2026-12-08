import { redirectToSettingsTab } from "../_lib/redirect-to-tab";

/** Approval rules are a tab of Users & permissions. */
export default function ApprovalRulesSettingsPage({ params }: { params: Promise<{ businessId: string }> }) {
  return redirectToSettingsTab(params, "users", "approvals");
}

import { redirect } from "next/navigation";
import { approvalsEnabled } from "@/modules/approvals/approvals-switch";
import { redirectToSettingsTab } from "../_lib/redirect-to-tab";

/** Approval rules are a tab of Users & permissions. */
export default async function ApprovalRulesSettingsPage({ params }: { params: Promise<{ businessId: string }> }) {
  if (!approvalsEnabled()) redirect(`/b/${(await params).businessId}/settings`);
  return redirectToSettingsTab(params, "users", "approvals");
}

import { redirect } from "next/navigation";

/** The approval rules were taken out. */
export default async function ApprovalRulesSettingsPage({ params }: { params: Promise<{ businessId: string }> }) {
  redirect(`/b/${(await params).businessId}/settings`);
}

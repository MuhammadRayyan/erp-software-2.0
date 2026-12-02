import { redirect } from "next/navigation";

/** Email templates now live in a tab of the Email settings page. */
export default async function EmailTemplatesSettingsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  redirect(`/b/${businessId}/settings/email?tab=templates`);
}

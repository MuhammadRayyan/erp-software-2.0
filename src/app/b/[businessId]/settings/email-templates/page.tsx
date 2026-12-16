import { redirect } from "next/navigation";
import { requireAccountFeature } from "@/core/permissions/require-module";

/** Email templates now live in a tab of the Email settings page. */
export default async function EmailTemplatesSettingsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  await requireAccountFeature(businessId, "email.send_documents");
  redirect(`/b/${businessId}/settings/email?tab=templates`);
}

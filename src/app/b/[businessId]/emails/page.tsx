import { redirect } from "next/navigation";

/** Sent emails moved to Settings › Email (tab "Sent emails"); old links and bookmarks land there. */
export default async function SentEmailsRedirect({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  redirect(`/b/${businessId}/settings/email?tab=sent-emails`);
}

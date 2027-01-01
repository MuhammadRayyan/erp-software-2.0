import { redirect } from "next/navigation";

/** The approval queue was taken out; links in old emails lead to the overview. */
export default async function ApprovalsPage({ params }: { params: Promise<{ businessId: string }> }) {
  redirect(`/b/${(await params).businessId}/overview`);
}

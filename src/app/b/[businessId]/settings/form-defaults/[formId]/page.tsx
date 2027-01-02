import { redirect } from "next/navigation";

/** Every document's own page of defaults is now part of the one page. */
export default async function OldFormDefaultsPage({ params }: { params: Promise<{ businessId: string }> }) {
  redirect(`/b/${(await params).businessId}/settings/form-defaults`);
}

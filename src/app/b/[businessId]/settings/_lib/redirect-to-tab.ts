import { redirect } from "next/navigation";

/**
 * Settings pages that became a tab of a grouped page redirect there, so old
 * bookmarks and links keep working. Query parameters (other than tab) are kept.
 */
export async function redirectToSettingsTab(
  params: Promise<{ businessId: string }>,
  page: string,
  tab: string,
  searchParams?: Promise<Record<string, string | string[] | undefined>>,
): Promise<never> {
  const { businessId } = await params;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries((await searchParams) ?? {})) {
    if (key === "tab" || value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) query.append(key, item);
  }
  query.set("tab", tab);
  redirect(`/b/${businessId}/settings/${page}?${query.toString()}`);
}

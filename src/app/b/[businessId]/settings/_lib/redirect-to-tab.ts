import { redirect } from "next/navigation";

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * Settings pages that moved lead on to where they are now, so old bookmarks
 * and links keep working. Query parameters (other than tab) are kept.
 */
export async function redirectToSettingsTab(
  params: Promise<{ businessId: string }>,
  page: string,
  tab: string | null,
  searchParams?: Promise<SearchParams>,
): Promise<never> {
  const { businessId } = await params;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries((await searchParams) ?? {})) {
    if (key === "tab" || value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) query.append(key, item);
  }
  if (tab) query.set("tab", tab);
  redirect(`/b/${businessId}/settings/${page}${query.size ? `?${query.toString()}` : ""}`);
}

/** The same for a tab that became a page: `moved` holds the page each old tab is now. */
export async function redirectMovedTab(params: Promise<{ businessId: string }>, searchParams: Promise<SearchParams>, moved: Record<string, string>) {
  const { tab } = await searchParams;
  if (typeof tab === "string" && Object.hasOwn(moved, tab)) await redirectToSettingsTab(params, moved[tab], null, searchParams);
}

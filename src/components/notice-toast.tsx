"use client";

import { useEffect } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "@/lib/toast";
import { SEE, businessOfPath, insidePath, withParams } from "@/lib/way-back";

/** The entry a step back was taken from. The step takes a moment, and a second one meanwhile (the message leaves the address) would lead one page too far. */
let leaving = "";

/**
 * A form that is saved or cancelled gives its place in the history to the page
 * it was opened from, which is then there twice: the first Back would show the
 * same page again. One step back brings the two together. Browsers that don't
 * tell which page came before keep both, and so does a page that was loaded in
 * full twice: the step back would load it a third time and undo a click made
 * meanwhile.
 */
function dropRepeatedPage() {
  const { navigation } = window as { navigation?: { currentEntry: { index: number; key: string; url: string | null } | null; entries(): { url: string | null; sameDocument: boolean }[] } };
  const here = navigation?.currentEntry;
  if (!here?.url || here.index === 0 || here.key === leaving) return;
  const before = navigation?.entries()[here.index - 1];
  if (before?.url !== here.url || !before.sameDocument) return;
  leaving = here.key;
  window.history.back();
}

/**
 * Shows the message a save left in the address (`?notice=`), once: the address
 * loses it at the same moment, so Back and a reload don't bring it back.
 * `see`: the record it is about, when the save led to another page. One for
 * the whole app, in the business layout.
 */
export function NoticeToast() {
  const pathname = usePathname();
  const businessId = businessOfPath(pathname);
  const router = useRouter();
  const search = useSearchParams();
  const message = search.get("notice");
  const view = insidePath(search.get(SEE));

  useEffect(() => {
    if (!message) return;
    toast.success(message, view ? { action: { label: "View", onClick: () => router.push(`/b/${businessId}${view}`) } } : undefined);
    const { pathname: path, search: all, hash } = window.location;
    // Without Next's own history state, or its router would keep the old address and bring the message back.
    window.history.replaceState(null, "", `${withParams(path + all, { notice: null, [SEE]: null })}${hash}`);
  }, [message, view, businessId, router]);

  const query = search.toString();
  useEffect(dropRepeatedPage, [pathname, query]);
  return null;
}

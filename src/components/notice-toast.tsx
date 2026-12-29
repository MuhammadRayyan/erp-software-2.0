"use client";

import { useEffect } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "@/lib/toast";
import { SEE, businessOfPath, insidePath, withParams } from "@/lib/way-back";

/**
 * Shows the message a save left in the address (`?notice=`), once: the address
 * loses it at the same moment, so Back and a reload don't bring it back.
 * `see`: the record it is about, when the save led to another page. One for
 * the whole app, in the business layout.
 */
export function NoticeToast() {
  const businessId = businessOfPath(usePathname());
  const router = useRouter();
  const search = useSearchParams();
  const message = search.get("notice");
  const view = insidePath(search.get(SEE));

  useEffect(() => {
    if (!message) return;
    toast.success(message, view ? { action: { label: "View", onClick: () => router.push(`/b/${businessId}${view}`) } } : undefined);
    const { pathname, search: query, hash } = window.location;
    // Without Next's own history state, or its router would keep the old address and bring the message back.
    window.history.replaceState(null, "", `${withParams(pathname + query, { notice: null, [SEE]: null })}${hash}`);
  }, [message, view, businessId, router]);
  return null;
}

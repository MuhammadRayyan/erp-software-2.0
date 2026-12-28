"use client";

import { useEffect } from "react";
import { toast } from "@/lib/toast";

/**
 * Shows the `?notice=` message a server action redirected with, then drops the
 * parameter from the URL so a reload or Back does not show it again.
 */
export function NoticeToast({ message }: { message?: string }) {
  useEffect(() => {
    if (!message) return;
    toast.success(message);
    const url = new URL(window.location.href);
    if (url.searchParams.has("notice")) {
      url.searchParams.delete("notice");
      // Without Next's own history state, or its router would keep the old address and bring the message back.
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    }
  }, [message]);
  return null;
}

"use client";

import { useEffect, useRef } from "react";
import { useSearchParams } from "next/navigation";

/** Opens a window of this page when its address asks for it (`open-window.ts`), once, and takes the parameter out again. */
export function useOpenedBy(parameter: string, open: (() => void) | undefined) {
  const asked = useSearchParams().get(parameter) === "1";
  const done = useRef(false);
  useEffect(() => {
    if (!asked) {
      done.current = false;
      return;
    }
    if (!open || done.current) return;
    done.current = true;
    open();
    const url = new URL(window.location.href);
    url.searchParams.delete(parameter);
    // An empty state, so that Next.js follows the new address.
    window.history.replaceState({}, "", url.toString());
  }, [asked, open, parameter]);
}

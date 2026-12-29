"use client";

import { useCallback, useMemo } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { businessOfPath, detourHref, savedHref, wayBackOf, type Detour, type Saved, type WayBack } from "@/lib/way-back";

/** The way back this form was opened with (src/lib/way-back.ts), if any. */
export function useWayBack(): WayBack | null {
  const businessId = businessOfPath(usePathname());
  const search = useSearchParams();
  return useMemo(() => (businessId ? wayBackOf(search, businessId) : null), [businessId, search]);
}

/** Adds this page to a form's address as its way back, where a link can't be a `DetourLink`. */
export function useDetour(): (href: string, detour: Detour) => string {
  const pathname = usePathname();
  const search = useSearchParams();
  return useCallback((href, detour) => detourHref(href, detour, pathname, search), [pathname, search]);
}

/**
 * Leaves a form after its save, for actions that answer instead of
 * redirecting (`openSaved` is the same on the server): back where the form was
 * opened from, or to the saved record, in the form's place in the history.
 */
export function useOpenSaved(): (saved: Saved) => void {
  const businessId = businessOfPath(usePathname());
  const search = useSearchParams();
  const router = useRouter();
  return useCallback((saved) => router.replace(savedHref(search, businessId, saved)), [businessId, router, search]);
}

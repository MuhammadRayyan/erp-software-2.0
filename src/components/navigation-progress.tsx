"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";

/** Only navigations slower than this show the bar, so normal clicks feel instant. */
const SHOW_AFTER_MS = 300;
/** Give up on the bar if a navigation never completes (e.g. it was cancelled). */
const GIVE_UP_AFTER_MS = 15_000;

function isInternalNavigation(event: MouseEvent): boolean {
  if (event.defaultPrevented || event.button !== 0) return false;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  const anchor = event.target instanceof Element ? event.target.closest("a") : null;
  if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) return false;
  const href = anchor.getAttribute("href");
  if (!href || href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:")) return false;
  try {
    const url = new URL(anchor.href, window.location.href);
    if (url.origin !== window.location.origin) return false;
    // Same page (or only the #hash changes): nothing to load.
    return url.pathname + url.search !== window.location.pathname + window.location.search;
  } catch {
    return false;
  }
}

/**
 * A thin bar at the very top that appears only when moving to another page
 * takes longer than {@link SHOW_AFTER_MS}. The current page stays on screen
 * until the next one is ready (no loading screens), so fast navigations show
 * nothing at all and slow ones still give feedback.
 */
export function NavigationProgress() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [visible, setVisible] = useState(false);
  const showTimer = useRef<number | null>(null);
  const giveUpTimer = useRef<number | null>(null);

  const clearTimers = () => {
    if (showTimer.current !== null) window.clearTimeout(showTimer.current);
    if (giveUpTimer.current !== null) window.clearTimeout(giveUpTimer.current);
    showTimer.current = null;
    giveUpTimer.current = null;
  };

  // Navigation finished: the address changed.
  useEffect(() => {
    clearTimers();
    setVisible(false);
  }, [pathname, searchParams]);

  useEffect(() => {
    const start = () => {
      clearTimers();
      showTimer.current = window.setTimeout(() => setVisible(true), SHOW_AFTER_MS);
      giveUpTimer.current = window.setTimeout(() => {
        clearTimers();
        setVisible(false);
      }, GIVE_UP_AFTER_MS);
    };
    const onClick = (event: MouseEvent) => {
      if (isInternalNavigation(event)) start();
    };
    // Capture phase: runs before Next's Link handler, which prevents the default.
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", start);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", start);
      clearTimers();
    };
  }, []);

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-x-0 top-0 z-[100] h-0.5 overflow-hidden"
      data-state={visible ? "loading" : "idle"}
    >
      <div className={visible ? "nav-progress-bar h-full bg-primary" : "h-full w-0"} />
    </div>
  );
}

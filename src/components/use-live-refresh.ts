"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

const LIVE_REFRESH_CHANNEL = "uae-manager-live-sync";

/**
 * Broadcast an immediate invalidation message across all open browser tabs
 * in the same origin (e.g. after issuing or revising a document).
 */
export function broadcastLiveRefresh() {
  if (typeof window !== "undefined" && typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel(LIVE_REFRESH_CHANNEL);
      channel.postMessage({ type: "refresh", timestamp: Date.now() });
      channel.close();
    } catch {
      // BroadcastChannel unavailable in current environment
    }
  }
}

/** A page older than this when it opens is read again. */
const FRESH_MS = 3_000;

/**
 * The smallest difference seen between this computer's clock and the time the
 * server put on a page: how far apart the two clocks are, plus the time a page
 * takes to arrive. Anything above it is the page's age.
 */
let smallestDifference = Infinity;

/** How long ago the server made a page, whatever this computer's clock says. */
export function pageAgeMs(renderedAt: number, now = Date.now()): number {
  const difference = now - renderedAt;
  smallestDifference = Math.min(smallestDifference, difference);
  return difference - smallestDifference;
}

/**
 * Keeps a list current: on return to the tab, on Back, when another tab saves
 * something, and when it opens from the browser's memory. A page the server
 * has only just made is left alone; reading it again would double the work of
 * every click.
 */
export function useLiveRefresh(options: {
  /** When the server made the page (its clock). */
  renderedAt: number;
  intervalMs?: number;
  minStaleMs?: number;
}) {
  const router = useRouter();
  const { renderedAt, intervalMs = 0, minStaleMs = 60_000 } = options;
  const lastRefreshRef = useRef<number>(0);
  const opened = useRef(false);

  useEffect(() => {
    const age = pageAgeMs(renderedAt);
    lastRefreshRef.current = Date.now();
    // Only as the page opens: the answer to a refresh is never refreshed again, however slow it was.
    if (!opened.current && age > FRESH_MS) router.refresh();
    opened.current = true;
  }, [router, renderedAt]);

  useEffect(() => {
    const triggerRefresh = (force = false) => {
      const now = Date.now();
      // Throttle rapid consecutive events within 1 second
      if (lastRefreshRef.current > 0 && now - lastRefreshRef.current < 1000) return;
      // Passive focus/visibility/pageshow triggers only refresh when the view has aged past minStaleMs
      if (!force && lastRefreshRef.current > 0 && now - lastRefreshRef.current < minStaleMs) return;
      lastRefreshRef.current = now;
      router.refresh();
    };

    const onFocus = () => {
      triggerRefresh(false);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        triggerRefresh(false);
      }
    };

    const onPageShow = () => {
      triggerRefresh(false);
    };

    const onPopState = () => {
      triggerRefresh(true);
    };

    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("popstate", onPopState);

    let channel: BroadcastChannel | undefined;
    try {
      if (typeof BroadcastChannel !== "undefined") {
        channel = new BroadcastChannel(LIVE_REFRESH_CHANNEL);
        channel.onmessage = () => {
          triggerRefresh(true);
        };
      }
    } catch {
      // Ignore BroadcastChannel setup error
    }

    let intervalId: NodeJS.Timeout | undefined;
    if (intervalMs > 0) {
      intervalId = setInterval(() => {
        if (document.visibilityState === "visible") {
          triggerRefresh(true);
        }
      }, intervalMs);
    }

    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("popstate", onPopState);
      if (channel) {
        channel.close();
      }
      if (intervalId) clearInterval(intervalId);
    };
  }, [router, intervalMs, minStaleMs]);
}

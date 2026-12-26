"use client";

import { useLiveRefresh } from "./use-live-refresh";

export function LiveRefreshClient(props: Parameters<typeof useLiveRefresh>[0]) {
  useLiveRefresh(props);
  return null;
}

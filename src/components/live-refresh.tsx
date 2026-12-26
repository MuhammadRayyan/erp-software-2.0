import { LiveRefreshClient } from "./live-refresh-client";

/** For list pages: keeps the list current (`useLiveRefresh`). Rendered by the server, so the browser knows how old the page is. */
export function LiveRefresh({ intervalMs, minStaleMs }: { intervalMs?: number; minStaleMs?: number } = {}) {
  // eslint-disable-next-line react-hooks/purity -- the time of this render is the point
  return <LiveRefreshClient renderedAt={Date.now()} intervalMs={intervalMs} minStaleMs={minStaleMs} />;
}

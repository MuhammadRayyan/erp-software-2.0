// Shown inside the business shell while a page renders on the server, so a
// click answers at once instead of waiting for the whole page. Kept plain: a
// title bar and a panel, with a slow pulse (none with reduced motion).
export default function BusinessPageLoading() {
  return (
    <div className="page-container" aria-busy="true" aria-label="Loading">
      <div className="mb-6 h-8 w-56 rounded-md bg-surface-muted motion-safe:animate-pulse" />
      <div className="data-panel space-y-3 p-4">
        <div className="h-9 w-full rounded-md bg-surface-muted motion-safe:animate-pulse" />
        <div className="h-4 w-11/12 rounded bg-surface-muted/70 motion-safe:animate-pulse" />
        <div className="h-4 w-10/12 rounded bg-surface-muted/70 motion-safe:animate-pulse" />
        <div className="h-4 w-9/12 rounded bg-surface-muted/70 motion-safe:animate-pulse" />
      </div>
    </div>
  );
}

/**
 * Sends a browser-side crash to the error log. Errors with a digest came from
 * the server and are already logged there, so they are skipped.
 */
export function reportClientError(error: Error & { digest?: string }): void {
  if (typeof window === "undefined" || error.digest) return;
  try {
    void fetch("/api/client-errors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      keepalive: true,
      body: JSON.stringify({
        message: String(error.message || error.name || "Unknown error").slice(0, 2000),
        stack: error.stack?.slice(0, 8000),
        path: window.location.pathname,
      }),
    }).catch(() => undefined);
  } catch {
    // Never let reporting break the error screen.
  }
}

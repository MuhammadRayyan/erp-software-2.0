/**
 * The client IP for rate limiting. The rightmost `x-forwarded-for` entry is
 * appended by the nearest proxy (Caddy), so it is the least spoofable value
 * when a single trusted proxy fronts the app; `x-real-ip` is the fallback.
 */
export function clientIpFromHeaders(headers: Pick<Headers, "get">): string {
  const forwarded = headers.get("x-forwarded-for");
  const parts = forwarded?.split(",").map((part) => part.trim()).filter(Boolean) ?? [];
  if (parts.length > 0) return parts[parts.length - 1];
  return headers.get("x-real-ip")?.trim() || "unknown";
}

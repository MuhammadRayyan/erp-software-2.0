import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { SIGNED_OUT } from "@/lib/save-failure";
import { buildContentSecurityPolicy, createCspNonce } from "@/core/security/csp";

/** A server action's request; the page's own requests carry no such header. */
const ACTION_HEADER = "next-action";

const PROTECTED_PREFIXES = ["/b/", "/b", "/businesses", "/super-admin", "/admin", "/profile"];

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const sessionToken =
    request.cookies.get("better-auth.session_token")?.value ||
    request.cookies.get("__Secure-better-auth.session_token")?.value;

  const isProtected = PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix + "/")
  );

  if (isProtected && !sessionToken) {
    // Saving with an ended session: an answer the form can show, instead of the sign-in page it can't read.
    if (request.headers.has(ACTION_HEADER)) return new NextResponse(SIGNED_OUT, { status: 401, headers: { "Content-Type": "text/plain" } });
    const loginUrl = new URL("/login", request.url);
    // With tabs, filters and what a new document is made from. `_rsc` is Next.js's own.
    const search = new URLSearchParams(request.nextUrl.search);
    search.delete("_rsc");
    loginUrl.searchParams.set("redirect", search.size ? `${pathname}?${search}` : pathname);
    return NextResponse.redirect(loginUrl);
  }

  // Per-request nonce: Next.js reads it from the request CSP header and adds it
  // to its scripts; the same policy goes on the response for the browser.
  const nonce = createCspNonce();
  const contentSecurityPolicy = buildContentSecurityPolicy({ nonce, isDev: process.env.NODE_ENV !== "production" });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-pathname", pathname);
  requestHeaders.set("x-search", request.nextUrl.search);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", contentSecurityPolicy);

  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });
  response.headers.set("Content-Security-Policy", contentSecurityPolicy);
  return response;
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - api (API routes)
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico, sitemap.xml, robots.txt (metadata files)
     */
    "/((?!api|monitoring|_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt).*)",
  ],
};

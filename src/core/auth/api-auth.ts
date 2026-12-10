import { NextResponse } from "next/server";
import { getCurrentSession } from "@/core/auth/session";
import { getBusinessAccess, hasActionPermission, type ActionKey } from "@/core/permissions/permissions";
import { accountReadOnlyMessage, READ_ONLY_ACTIONS } from "@/core/admin/plans";
import type { ModuleKey } from "@/core/permissions/permissions";
import { getTrustedOrigins } from "@/core/config/app-url";
import { assertActiveUser } from "./active-user";

type ApiAuthOptions = {
  businessId?: string;
  module?: ModuleKey;
  action?: ActionKey;
  requireAdmin?: boolean;
  /** The route changes the business (or sends something out) even though its action is view/export. */
  write?: boolean;
};

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function originOf(value: string | null): string | null {
  if (!value || value === "null") return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/**
 * Cross-site request check for state-changing requests (anything but GET, HEAD,
 * OPTIONS). Session cookies are SameSite=Lax, which still lets some cross-site
 * requests through (top-level form POSTs from a sibling subdomain, older
 * browsers), so a state change must come from one of the app's trusted origins:
 * `Origin` when the browser sends it, else `Referer`. A request with neither is
 * refused — browsers always send `Origin` on fetch/XHR POSTs, including the
 * app's own. Server actions are checked by Next.js itself and use
 * `requireActionAuth`.
 *
 * Returns null when allowed, or the reason it was refused.
 */
export function checkSameOriginRequest(
  request: { method: string; headers: Pick<Headers, "get"> },
  trustedOrigins: readonly string[] = getTrustedOrigins(),
): string | null {
  if (SAFE_METHODS.has(request.method.toUpperCase())) return null;
  if (request.headers.get("sec-fetch-site") === "cross-site") return "cross-site request";
  const origin = originOf(request.headers.get("origin")) ?? originOf(request.headers.get("referer"));
  if (!origin) return "missing origin";
  return trustedOrigins.includes(origin) ? null : "untrusted origin";
}

/**
 * A read-only account (trial ended, or switched by the platform admin) reads
 * and downloads only: the message to refuse a route that changes something
 * (an action other than view/export, or `write`), else null.
 */
export function readOnlyRefusal(
  access: { readOnly: boolean; account: Parameters<typeof accountReadOnlyMessage>[0] },
  options: Pick<ApiAuthOptions, "action" | "write">,
): string | null {
  const writes = options.write || (options.action !== undefined && !READ_ONLY_ACTIONS.includes(options.action));
  return writes && access.readOnly ? accountReadOnlyMessage(access.account) : null;
}

async function authorize(options?: ApiAuthOptions) {
  const session = await getCurrentSession();
  if (!session) {
    return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }
  try { assertActiveUser(session.user.id); }
  catch { return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) }; }

  if (options?.businessId) {
    const access = getBusinessAccess(options.businessId, session.user.id);
    if (!access) {
      return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
    }

    // A suspended business (or one whose owner is suspended) serves nothing but the platform admin.
    if (access.business.status === "suspended" && !access.isSuperAdmin) {
      return { error: NextResponse.json({ error: "This business is suspended." }, { status: 403 }) };
    }

    const readOnly = readOnlyRefusal(access, options);
    if (readOnly) return { error: NextResponse.json({ error: readOnly }, { status: 403 }) };

    if (options.requireAdmin && access.membership.role !== "administrator") {
      return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
    }

    if (options.module && !hasActionPermission(options.businessId, session.user.id, options.module, options.action ?? "view")) {
      return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
    }

    return { session, access };
  }

  return { session, access: null };
}

/**
 * Route handlers: the signed-in person, their access to `businessId` (and the
 * module action, when given), and — for state-changing methods — a request
 * from one of the app's own origins.
 */
export async function requireApiAuth(request: Request, options?: ApiAuthOptions) {
  const refused = checkSameOriginRequest(request);
  if (refused) {
    return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  }
  return authorize(options);
}

/**
 * Server actions: the same checks without the origin check, which Next.js
 * already applies to every server action (Origin must match the host).
 */
export async function requireActionAuth(options?: ApiAuthOptions) {
  return authorize(options);
}

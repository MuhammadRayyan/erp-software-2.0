import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentSession } from "@/core/auth/session";
import { checkSameOriginRequest } from "@/core/auth/api-auth";
import { logger } from "@/core/logger";
import { businessIdFromPath } from "@/core/logging/server-log";

export const runtime = "nodejs";

const body = z.object({
  message: z.string().max(2000),
  stack: z.string().max(8000).optional(),
  path: z.string().max(500).optional(),
});

// A crash loop in one tab must not flood the log: at most 20 reports per person per minute.
const recent = new Map<string, number[]>();
function allowed(userId: string): boolean {
  const now = Date.now();
  const times = (recent.get(userId) ?? []).filter((time) => now - time < 60_000);
  if (times.length >= 20) return false;
  times.push(now);
  recent.set(userId, times);
  return true;
}

/** POST /api/client-errors — a page crashed in the signed-in person's browser. */
export async function POST(request: Request) {
  // Only the app's own pages report errors; other sites cannot fill the log.
  if (checkSameOriginRequest(request)) return new NextResponse(null, { status: 204 });
  const session = await getCurrentSession();
  if (!session) return new NextResponse(null, { status: 204 });
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !allowed(session.user.id)) return new NextResponse(null, { status: 204 });

  const { message, stack, path } = parsed.data;
  logger.error(`Browser error: ${message.split("\n")[0].slice(0, 300)}`, {
    userId: session.user.id,
    businessId: businessIdFromPath(path),
    metadata: { path, error: { name: "Error", message, stack }, userAgent: request.headers.get("user-agent") },
  });
  return new NextResponse(null, { status: 204 });
}

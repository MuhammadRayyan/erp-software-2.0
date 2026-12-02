import { NextResponse } from "next/server";
import { requireApiAuth } from "@/core/auth/api-auth";
import { getSetupChecklist } from "@/modules/onboarding/setup-checklist-service";
import type { SetupStatus } from "@/modules/onboarding/setup-status";

/**
 * What the top-bar setup button shows. Only administrators get it, and only
 * while setup is unfinished and not put off or skipped.
 *
 * A GET route rather than a server action: the button re-reads this on every
 * page change, and a server action there makes Next.js refresh the page, which
 * throws away the page that was preloaded on hover.
 */
export async function GET(request: Request, { params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { session, access, error } = await requireApiAuth(request, { businessId });
  if (error || !session || !access) return error;

  let status: SetupStatus = { show: false };
  if (access.membership.role === "administrator") {
    const checklist = getSetupChecklist(businessId, session.user.id);
    if (!checklist.complete && checklist.visibility === "visible") {
      status = { show: true, doneCount: checklist.doneCount, requiredCount: checklist.requiredCount, steps: checklist.steps };
    }
  }
  return NextResponse.json(status, { headers: { "Cache-Control": "no-store" } });
}

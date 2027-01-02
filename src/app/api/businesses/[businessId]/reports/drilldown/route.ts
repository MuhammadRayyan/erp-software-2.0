import { NextResponse } from "next/server";
import { actionErrorMessage } from "@/lib/action-result";
import { requireApiAuth } from "@/core/auth/api-auth";
import { DRILLDOWN_KINDS, getReportDrilldown } from "@/modules/reports/drilldown-service";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ businessId: string }> },
) {
  const { businessId } = await params;
  const { session, access, error: authError } = await requireApiAuth(request, {
    businessId,
    module: "any-report",
    action: "view",
  });
  if (authError || !session || !access) return authError;

  const url = new URL(request.url);
  const kind = DRILLDOWN_KINDS.find((entry) => entry === url.searchParams.get("kind"));
  if (!kind) return NextResponse.json({ error: "Invalid drill-down kind." }, { status: 400 });

  try {
    const data = getReportDrilldown(businessId, session.user.id, {
      ...Object.fromEntries(url.searchParams),
      kind,
    });
    return NextResponse.json({ data, currency: access.business.currency });
  } catch (error) {
    return NextResponse.json(
      { error: actionErrorMessage(error, "Could not load transactions.") },
      { status: 400 },
    );
  }
}

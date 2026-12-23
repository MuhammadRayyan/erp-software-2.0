import { NextResponse } from "next/server";
import { requireApiAuth } from "@/core/auth/api-auth";
import { searchBusiness } from "@/modules/search/search-service";

export const runtime = "nodejs";

/** What Ctrl+K finds in the business; each kind only for users who may view it. */
export async function GET(request: Request, { params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { session, access, error } = await requireApiAuth(request, { businessId });
  if (error || !session || !access) return error ?? NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const results = searchBusiness(businessId, session.user.id, new URL(request.url).searchParams.get("q") ?? "");
  return NextResponse.json({ results }, { headers: { "Cache-Control": "no-store" } });
}

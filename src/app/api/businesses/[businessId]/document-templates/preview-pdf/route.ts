import { NextResponse } from "next/server";
import { requireApiAuth } from "@/core/auth/api-auth";
import { renderDocumentPdf } from "@/modules/document-templates/template-registry";
import { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { templateSettingsSchema } from "@/modules/document-templates/template-settings";
import { applyTypeFields } from "@/modules/document-templates/print-fields";
import { sampleBankDetails } from "@/modules/document-templates/bank-details";
import { usesInventoryLocations } from "@/modules/inventory/inventory-location-service";
import { getSampleData } from "@/modules/document-templates/sample-data";
import { logger } from "@/core/logger";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ businessId: string }> }
) {
  try {
    const { businessId } = await params;
    const { session, access, error: authError } = await requireApiAuth(request, { businessId, module: "settings" });
    if (authError || !session || !access) return authError;

    const url = new URL(request.url);
    const documentType = url.searchParams.get("type") || "sales-invoice";
    const profile = getBusinessProfile(businessId, session.user.id);
    const sampleData = getSampleData(documentType, access.business.name, profile, access.business.currency, sampleBankDetails(businessId, session.user.id, documentType, profile.legalName || access.business.name), usesInventoryLocations(businessId, session.user.id));

    const pdfBuffer = await renderDocumentPdf(businessId, session.user.id, documentType, sampleData);

    return new NextResponse(new Uint8Array(pdfBuffer), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="preview-${documentType}.pdf"`,
        "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
        "X-Frame-Options": "SAMEORIGIN",
      },
    });
  } catch (error) {
    logger.error("Template PDF preview failed", { error, businessId: (await params).businessId });
    return new NextResponse("Internal Server Error", { status: 500 });
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ businessId: string }> }
) {
  try {
    const { businessId } = await params;
    const { session, access, error: authError } = await requireApiAuth(request, { businessId, module: "settings" });
    if (authError || !session || !access) return authError;

    const body = await request.json();
    const documentType = body.documentType || "sales-invoice";
    // Unfinished input (e.g. a half-typed colour) gets a readable reason, not a 500.
    let parsedSettings: ReturnType<typeof templateSettingsSchema.parse> | undefined;
    if (body.settings) {
      const parsed = templateSettingsSchema.safeParse(body.settings);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return previewError(400, `Check “${String(issue?.path.join(".") || "settings")}”: ${issue?.message ?? "invalid value"}.`);
      }
      parsedSettings = applyTypeFields(parsed.data, documentType);
    }

    const profile = getBusinessProfile(businessId, session.user.id);
    const sampleData = getSampleData(documentType, access.business.name, profile, access.business.currency, sampleBankDetails(businessId, session.user.id, documentType, profile.legalName || access.business.name), usesInventoryLocations(businessId, session.user.id));

    const pdfBuffer = await renderDocumentPdf(businessId, session.user.id, documentType, sampleData, parsedSettings);

    return new NextResponse(new Uint8Array(pdfBuffer), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="preview-${documentType}.pdf"`,
        "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
        "X-Frame-Options": "SAMEORIGIN",
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Handlebars parse errors from a custom HTML template: show the user what is wrong (their input, not a failure).
    if (/Parse error|Expecting|Missing helper|not defined in|Unclosed|doesn't match/i.test(message)) {
      return previewError(422, `Your custom HTML has an error: ${message.split("\n").slice(0, 4).join(" ").slice(0, 300)}`);
    }
    logger.error("Template PDF preview failed", { error, businessId: (await params).businessId });
    return previewError(500, "The preview could not be created. Try again, or undo your last change.");
  }
}

function previewError(status: number, message: string) {
  return NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

import { NextResponse } from "next/server";
import { actionErrorMessage } from "@/lib/action-result";
import { requireApiAuth } from "@/core/auth/api-auth";
import { getDocumentPdfModule } from "@/core/permissions/document-pdf-access";
import { generateDocumentPdf } from "@/modules/document-templates/pdf-service";
import { isStatementType, statementOptions } from "@/modules/document-templates/statement-data";
import { datesReversed, FROM_AFTER_TO } from "@/modules/reports/report-periods";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ businessId: string; documentType: string; documentId: string }> }
) {
  const { businessId, documentType, documentId } = await params;
  
  const requiredModule = getDocumentPdfModule(documentType);
  if (!requiredModule) {
    return NextResponse.json({ error: "Unsupported document type" }, { status: 404 });
  }

  const { session, access, error: authError } = await requireApiAuth(request, { businessId, module: requiredModule, action: "export" });
  if (authError || !session || !access) {
    return authError ?? NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // A statement's period and currency; other documents have none.
  const { from, to, currency } = Object.fromEntries(new URL(request.url).searchParams);
  if (isStatementType(documentType) && datesReversed({ dateFrom: from, dateTo: to })) return NextResponse.json({ error: `${FROM_AFTER_TO}.` }, { status: 422 });

  try {
    const { pdf, filename } = await generateDocumentPdf(
      businessId,
      session.user.id,
      access.business.name,
      access.business.currency,
      documentType,
      documentId,
      statementOptions({ from, to, currency }),
    );
    
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return NextResponse.json(
      { error: actionErrorMessage(error, "PDF generation failed") },
      { status: error instanceof Error && error.message.includes("not found") ? 404 : 500 }
    );
  }
}

import { renderDocumentPdf } from "@/modules/document-templates/template-registry";
import { buildDocumentTemplateData } from "@/modules/document-templates/document-data-extractor";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { getDocumentPdfModule } from "@/core/permissions/document-pdf-access";
import { canonicalDocumentType } from "@/modules/document-templates/document-capabilities";
import type { StatementOptions } from "@/modules/reports/party-statement-service";
import { getDocumentTemplateSettings } from "@/modules/document-templates/template-service";

export async function generateDocumentPdf(
  businessId: string,
  userId: string,
  businessName: string,
  baseCurrency: string,
  requestedType: string,
  documentId: string,
  /** Statements only: the period and currency. */
  options?: StatementOptions,
): Promise<{ pdf: Buffer; filename: string }> {
  const documentType = canonicalDocumentType(requestedType);
  const requiredModule = getDocumentPdfModule(documentType);
  if (!requiredModule) throw new Error("Unsupported document type.");
  assertMutationPermission(businessId, userId, requiredModule, "export");
  const { data, filename } = buildDocumentTemplateData(
    businessId,
    userId,
    businessName,
    baseCurrency,
    documentType,
    documentId,
    options,
  );

  // The document's chosen template, else its type's default.
  const settings = getDocumentTemplateSettings(businessId, userId, documentType, documentId);
  const pdf = await renderDocumentPdf(businessId, userId, documentType, data, settings);
  return { pdf: Buffer.from(pdf), filename };
}

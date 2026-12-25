/**
 * Worker entry for batch document PDFs (see run-in-worker.ts).
 *
 * This worker reads each document and builds the HTML of its page (or, for a
 * custom HTML template, the data to fill it with); the main thread prints it
 * with the shared headless Chromium pool, which lives there (one browser per
 * process).
 */
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { getDocumentPdfModule } from "@/core/permissions/document-pdf-access";
import { canonicalDocumentType } from "@/modules/document-templates/document-capabilities";
import { buildDocumentTemplateData, resolveDocumentVariant } from "@/modules/document-templates/document-data-extractor";
import { renderLayoutDocument } from "@/modules/document-templates/layout/layout-html";
import { onPage, pageLayoutOf } from "@/modules/document-templates/layout/page-layout";
import { getDocumentTemplateSettings } from "@/modules/document-templates/template-service";
import { templateSettingsSchema } from "@/modules/document-templates/template-settings";
import { serveWorkerTask } from "./worker-protocol";
import type { BatchDocumentPdfEvent, BatchDocumentPdfPayload } from "./jobs";

serveWorkerTask({
  "documents.pdf-batch": async (payload: BatchDocumentPdfPayload, { emit }) => {
    const { businessId, userId, businessName, baseCurrency, documentIds } = payload;
    const documentType = canonicalDocumentType(payload.documentType);
    const requiredModule = getDocumentPdfModule(documentType);
    if (!requiredModule) throw new Error("Unsupported document type.");
    assertMutationPermission(businessId, userId, requiredModule, "export");

    let produced = 0;
    for (const documentId of documentIds) {
      let event: BatchDocumentPdfEvent;
      try {
        // Same resolution as generateDocumentPdf(): the document's chosen template, else its type's default.
        const template = templateSettingsSchema.parse(getDocumentTemplateSettings(businessId, userId, documentType, documentId));
        const { data, filename } = buildDocumentTemplateData(businessId, userId, businessName, baseCurrency, documentType, documentId);
        if (template.templateType === "custom-html" && template.customHtml.trim() && !data.statement) {
          event = { ok: true, kind: "html", documentId, filename, template: template.customHtml, data, settings: template };
        } else {
          // Empty custom HTML prints the default page (renderDocumentPdf), as a single PDF does.
          const settings = onPage(template);
          const html = renderLayoutDocument(pageLayoutOf(settings)!, { data, variant: resolveDocumentVariant(documentType, settings, data), settings });
          event = { ok: true, kind: "page", documentId, filename, html, settings };
        }
        produced += 1;
      } catch (error) {
        event = { ok: false, documentId, error: error instanceof Error ? error.message : String(error) };
      }
      emit(event);
    }
    return { produced };
  },
});

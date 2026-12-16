/**
 * Worker entry for batch document PDFs (see run-in-worker.ts).
 *
 * Built-in templates are laid out by @react-pdf/renderer, which is pure
 * JavaScript and would otherwise hold the main event loop for ~60 ms per
 * document; that render happens here. Custom-HTML templates are printed by
 * the shared headless Chromium pool, which lives on the main thread (one
 * browser per process): for those this worker only extracts the document
 * data and the main thread hands it to renderHtmlTemplate().
 */
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { getDocumentPdfModule } from "@/core/permissions/document-pdf-access";
import { buildDocumentTemplateData, resolveDocumentVariant } from "@/modules/document-templates/document-data-extractor";
import { renderLayoutDocument } from "@/modules/document-templates/layout/layout-html";
import { pageLayoutOf } from "@/modules/document-templates/layout/page-layout";
import { generateDocumentPdf } from "@/modules/document-templates/pdf-service";
import { getDocumentTemplateSettings } from "@/modules/document-templates/template-service";
import { templateSettingsSchema } from "@/modules/document-templates/template-settings";
import { serveWorkerTask } from "./worker-protocol";
import type { BatchDocumentPdfEvent, BatchDocumentPdfPayload } from "./jobs";

serveWorkerTask({
  "documents.pdf-batch": async (payload: BatchDocumentPdfPayload, { emit }) => {
    const { businessId, userId, businessName, baseCurrency, documentType, documentIds } = payload;
    const requiredModule = getDocumentPdfModule(documentType);
    if (!requiredModule) throw new Error("Unsupported document type.");
    assertMutationPermission(businessId, userId, requiredModule, "export");

    let produced = 0;
    for (const documentId of documentIds) {
      let event: BatchDocumentPdfEvent;
      const transfer: ArrayBuffer[] = [];
      try {
        // Same resolution as generateDocumentPdf(): the document's chosen template, else its type's default.
        const settings = templateSettingsSchema.parse(getDocumentTemplateSettings(businessId, userId, documentType, documentId));
        // Empty custom HTML prints the default page (renderDocumentPdf), as a single PDF does.
        const customHtml = settings.templateType === "custom-html" && settings.customHtml.trim() ? settings.customHtml : null;
        const pageLayout = pageLayoutOf(settings);
        if (pageLayout) {
          // Layout templates: the page HTML is built here; the main thread prints it with Chromium.
          const { data, filename } = buildDocumentTemplateData(businessId, userId, businessName, baseCurrency, documentType, documentId);
          const html = renderLayoutDocument(pageLayout, { data, variant: resolveDocumentVariant(documentType, settings, data), settings });
          event = { ok: true, kind: "page", documentId, filename, html, settings };
        } else if (customHtml) {
          assertMutationPermission(businessId, userId, requiredModule, "export");
          const { data, filename } = buildDocumentTemplateData(businessId, userId, businessName, baseCurrency, documentType, documentId);
          event = { ok: true, kind: "html", documentId, filename, template: customHtml, data, settings };
        } else {
          const { pdf, filename } = await generateDocumentPdf(businessId, userId, businessName, baseCurrency, documentType, documentId);
          const bytes = new Uint8Array(pdf.byteLength);
          bytes.set(pdf);
          transfer.push(bytes.buffer);
          event = { ok: true, kind: "pdf", documentId, filename, pdf: bytes };
        }
        produced += 1;
      } catch (error) {
        event = { ok: false, documentId, error: error instanceof Error ? error.message : String(error) };
      }
      emit(event, transfer);
    }
    return { produced };
  },
});

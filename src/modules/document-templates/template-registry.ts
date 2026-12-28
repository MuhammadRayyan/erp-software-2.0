import { isTrialBusiness } from "@/core/permissions/account-state";
import { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { embedDocumentImages } from "@/modules/document-images/document-image-service";
import type { ReportPrint } from "@/modules/reports/report-prints";
import { companyDetails } from "./company-details";
import { resolveDocumentVariant } from "./document-variant";
import { renderHtmlPage, renderHtmlTemplate } from "./html-templates/render";
import { renderLayoutDocument } from "./layout/layout-html";
import { onPage, pageLayoutOf } from "./layout/page-layout";
import { normalizeTemplateSettings } from "./layout/parts";
import { applyFieldChoices } from "./print-fields";
import { getTemplateSettings } from "./template-service";
import { defaultSettings, templateSettingsSchema, type TemplateSettings } from "./template-settings";
import type { DocumentTemplateData } from "./types";

/**
 * Prints a report on the business's letterhead: the header of the template
 * for all documents, then the report's tables, with page numbers.
 */
export async function renderReportPdf(businessId: string, userId: string, businessName: string, report: ReportPrint): Promise<Buffer> {
  // What a report always says; the rest of the header is the template's.
  const settings = { ...applyFieldChoices(onPage(getTemplateSettings(businessId, userId, "report")), { "header.title": true, "details.references": true }), showPageNumbers: true, pageFill: undefined };
  const data: DocumentTemplateData = {
    ...companyDetails(getBusinessProfile(businessId, userId), businessName),
    invoiceTitle: report.title,
    invoiceNumber: "",
    invoiceDate: "",
    references: report.details.flatMap(({ label, value }) => (value ? [{ label, value }] : [])),
    customerName: "",
    lines: [],
    subtotal: "",
    tax: "",
    total: "",
    trial: isTrialBusiness(businessId) || undefined,
    report: { tables: report.tables },
  };
  return renderHtmlPage(renderLayoutDocument(pageLayoutOf(settings)!, { data, variant: resolveDocumentVariant("report", settings, data), settings }));
}

/** Prints a document's data, statements of account included. `overrideSettings`: the settings it prints with as they are (else its type's default template). */
export async function renderDocumentPdf(
  businessId: string,
  userId: string,
  documentType: string,
  data: DocumentTemplateData & { invoiceTitle?: string; customerLabel?: string },
  overrideSettings?: Partial<TemplateSettings> | TemplateSettings,
): Promise<Buffer> {
  const base = overrideSettings ? { ...defaultSettings, ...overrideSettings } : getTemplateSettings(businessId, userId, documentType);
  // An override naming an old Standard design is read as its page.
  const template = normalizeTemplateSettings(templateSettingsSchema.parse(base));
  // Trial accounts' PDFs say TRIAL whichever design prints them (previews with sample data too).
  data = { ...data, trial: data.trial ?? (isTrialBusiness(businessId) || undefined) };

  // Custom HTML has no way to loop over a statement: it prints on the default page.
  if (template.templateType === "custom-html" && template.customHtml.trim() && !data.statement) {
    return renderHtmlTemplate(template.customHtml, data, template, (html) => embedDocumentImages(html, businessId));
  }

  // An empty custom HTML template prints the default page.
  const settings = onPage(template);
  return renderHtmlPage(embedDocumentImages(renderLayoutDocument(pageLayoutOf(settings)!, { data, variant: resolveDocumentVariant(documentType, settings, data), settings }), businessId));
}

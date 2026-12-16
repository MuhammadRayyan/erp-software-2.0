import { isTrialBusiness } from "@/core/permissions/account-state";

import { renderReactPdf } from "./react-pdf/render";
import { ModernDocumentTemplate } from "./react-pdf/modern-document-template";
import { ClassicStatementDocument, type StatementTemplateData } from "./react-pdf/statement-template";
import type { DocumentTemplateData, DocumentTemplateVariant } from "./types";
import { resolveDocumentVariant } from "./document-data-extractor";

import { renderHtmlPage, renderHtmlTemplate } from "./html-templates/render";
import { renderLayoutDocument } from "./layout/layout-html";
import { pageLayoutOf } from "./layout/page-layout";
import { getTemplateSettings, TEMPLATE_DOCUMENT_TYPES } from "./template-service";
import { normalizeTemplateSettings, standardLookFromPage } from "./layout/parts";
import { defaultSettings, templateSettingsSchema, type TemplateSettings } from "./template-settings";

export async function renderDocumentPdf(
  businessId: string,
  userId: string,
  documentType: string,
  data: DocumentTemplateData & { invoiceTitle?: string; customerLabel?: string },
  overrideSettings?: Partial<TemplateSettings> | TemplateSettings,
): Promise<Buffer> {
  const base = overrideSettings ? { ...defaultSettings, ...overrideSettings } : getTemplateSettings(businessId, userId, documentType);
  const parsed = templateSettingsSchema.parse(base);
  // Trade documents always print a page (an override naming an old Standard design is read as its page);
  // receipts, payments and payslips print the Standard layout as the page shows it.
  const templateType = (TEMPLATE_DOCUMENT_TYPES as readonly string[]).includes(documentType);
  // Settings already in the Standard layout (from settingsOf) are used as they are: converting them again
  // would rebuild a page from them and lose what the page hid.
  const settings = templateType ? normalizeTemplateSettings(parsed) : parsed.templateType === "modern" ? parsed : standardLookFromPage(parsed);
  // Trial accounts' PDFs say TRIAL whichever design prints them (previews with sample data too).
  data = { ...data, trial: data.trial ?? (isTrialBusiness(businessId) || undefined) };

  if (settings.templateType === "custom-html" && settings.customHtml.trim()) {
    return renderHtmlTemplate(settings.customHtml, data, settings);
  }

  const variant: DocumentTemplateVariant = resolveDocumentVariant(documentType, settings, data);

  // An empty custom HTML template prints the default page (types without a page keep the Standard layout).
  const pageLayout = settings.templateType === "custom-html"
    ? templateType ? pageLayoutOf(normalizeTemplateSettings({ ...settings, templateType: "layout", layout: null })) : null
    : pageLayoutOf(settings);
  if (pageLayout) {
    return renderHtmlPage(renderLayoutDocument(pageLayout, { data, variant, settings }));
  }

  return renderReactPdf(<ModernDocumentTemplate data={data} settings={settings} variant={variant} />);
}

export async function renderStatementPdf(
  businessId: string,
  userId: string,
  data: StatementTemplateData,
): Promise<Buffer> {
  // The all-documents look of the invoice template, as the Standard layout reads it.
  const settings = standardLookFromPage(getTemplateSettings(businessId, userId, "sales-invoice"));
  data = { ...data, trial: data.trial ?? (isTrialBusiness(businessId) || undefined) };

  // Statements print with the classic statement layout
  return renderReactPdf(<ClassicStatementDocument data={data} settings={settings} />);
}


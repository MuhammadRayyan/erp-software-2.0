import { isTrialBusiness } from "@/core/permissions/account-state";

import { renderReactPdf } from "./react-pdf/render";
import { ModernDocumentTemplate } from "./react-pdf/modern-document-template";
import { ClassicDocumentTemplate } from "./react-pdf/classic-document-template";
import { MinimalDocumentTemplate } from "./react-pdf/minimal-document-template";
import { ClassicStatementDocument, type StatementTemplateData } from "./react-pdf/statement-template";
import type { DocumentTemplateData, DocumentTemplateVariant } from "./types";
import { resolveDocumentVariant } from "./document-data-extractor";

import { renderHtmlPage, renderHtmlTemplate } from "./html-templates/render";
import { renderLayoutDocument } from "./layout/layout-html";
import { pageLayoutOf } from "./layout/page-layout";
import { getTemplateSettings } from "./template-service";
import { defaultSettings, templateSettingsSchema, type TemplateSettings } from "./template-settings";

export async function renderDocumentPdf(
  businessId: string,
  userId: string,
  documentType: string,
  data: DocumentTemplateData & { invoiceTitle?: string; customerLabel?: string },
  overrideSettings?: Partial<TemplateSettings> | TemplateSettings,
): Promise<Buffer> {
  const base = overrideSettings ? { ...defaultSettings, ...overrideSettings } : getTemplateSettings(businessId, userId, documentType);
  const settings = templateSettingsSchema.parse(base);
  // Trial accounts' PDFs say TRIAL whichever design prints them (previews with sample data too).
  data = { ...data, trial: data.trial ?? (isTrialBusiness(businessId) || undefined) };

  if (settings.templateType === "custom-html" && settings.customHtml) {
    return renderHtmlTemplate(settings.customHtml, data, settings);
  }

  const variant: DocumentTemplateVariant = resolveDocumentVariant(documentType, settings, data);

  const pageLayout = pageLayoutOf(settings);
  if (pageLayout) {
    return renderHtmlPage(renderLayoutDocument(pageLayout, { data, variant, settings }), settings);
  }

  if (settings.templateType === "classic") {
    return renderReactPdf(<ClassicDocumentTemplate data={data} settings={settings} variant={variant} />);
  }

  if (settings.templateType === "minimal") {
    return renderReactPdf(<MinimalDocumentTemplate data={data} settings={settings} variant={variant} />);
  }

  return renderReactPdf(<ModernDocumentTemplate data={data} settings={settings} variant={variant} />);
}

export async function renderStatementPdf(
  businessId: string,
  userId: string,
  data: StatementTemplateData,
): Promise<Buffer> {
  const settings = getTemplateSettings(businessId, userId, "sales-invoice");
  data = { ...data, trial: data.trial ?? (isTrialBusiness(businessId) || undefined) };

  // For statement we just use the classic layout
  return renderReactPdf(<ClassicStatementDocument data={data} settings={settings} />);
}


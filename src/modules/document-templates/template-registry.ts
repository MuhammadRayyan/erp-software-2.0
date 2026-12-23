import { isTrialBusiness } from "@/core/permissions/account-state";
import { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { companyDetails } from "./company-details";
import { resolveDocumentVariant } from "./document-variant";
import { renderHtmlPage, renderHtmlTemplate } from "./html-templates/render";
import { renderLayoutDocument } from "./layout/layout-html";
import { onPage, pageLayoutOf } from "./layout/page-layout";
import { normalizeTemplateSettings } from "./layout/parts";
import { renderStatementHtml, type StatementTemplateData } from "./layout/statement-page";
import { getTemplateSettings } from "./template-service";
import { defaultSettings, templateSettingsSchema, type TemplateSettings } from "./template-settings";
import type { DocumentTemplateData } from "./types";

/** Prints a document's data. `overrideSettings`: the settings it prints with as they are (else its type's default template). */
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

  if (template.templateType === "custom-html" && template.customHtml.trim()) {
    return renderHtmlTemplate(template.customHtml, data, template);
  }

  // An empty custom HTML template prints the default page.
  const settings = onPage(template);
  return renderHtmlPage(renderLayoutDocument(pageLayoutOf(settings)!, { data, variant: resolveDocumentVariant(documentType, settings, data), settings }));
}

/** Prints a statement of account on the sales invoice's default template. */
export async function renderStatementPdf(businessId: string, userId: string, data: StatementTemplateData): Promise<Buffer> {
  // Your address, phone and TRN as other documents print them; the statement's own name and logo win.
  const { companyName, logoUrl, ...company } = companyDetails(getBusinessProfile(businessId, userId), data.companyName);
  const statement = { ...company, ...data, companyName: data.companyName || companyName, logoUrl: data.logoUrl ?? logoUrl, trial: data.trial ?? (isTrialBusiness(businessId) || undefined) };
  return renderHtmlPage(renderStatementHtml(statement, getTemplateSettings(businessId, userId, "sales-invoice")));
}

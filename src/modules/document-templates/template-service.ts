import { assertBusinessAdministrator } from "@/core/permissions/mutation-permissions";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { getBusinessDb } from "@/core/db/business";
import { documentTemplates } from "@/core/db/business-schema";
import { defaultSettings, templateSettingsSchema, type TemplateSettings } from "./template-settings";

export function getTemplateSettings(businessId: string, userId: string, documentType: string = "sales-invoice"): TemplateSettings {
  const db = getBusinessDb(businessId, userId).db;
  const row = db
    .select()
    .from(documentTemplates)
    .where(eq(documentTemplates.documentType, documentType))
    .get();

  if (row && row.settingsJson) {
    try {
      return templateSettingsSchema.parse(JSON.parse(row.settingsJson));
    } catch {
      // Fall through to fallback
    }
  }

  // If specific documentType is not configured and is not sales-invoice, check if sales-invoice has default branding
  if (documentType !== "sales-invoice") {
    const defaultRow = db
      .select()
      .from(documentTemplates)
      .where(eq(documentTemplates.documentType, "sales-invoice"))
      .get();
    if (defaultRow && defaultRow.settingsJson) {
      try {
        return withoutDocumentWording(templateSettingsSchema.parse(JSON.parse(defaultRow.settingsJson)));
      } catch {
        // Fall through to defaultSettings
      }
    }
  }

  return defaultSettings;
}

export function saveTemplateSettings(businessId: string, userId: string, documentType: string, settings: unknown) {
  assertBusinessAdministrator(businessId, userId);
  const parsed = templateSettingsSchema.parse(settings);
  const context = getBusinessDb(businessId, userId);
  const current = context.db.select().from(documentTemplates).where(eq(documentTemplates.documentType, documentType)).get();
  const now = new Date().toISOString();

  if (current) {
    context.db.update(documentTemplates)
      .set({ settingsJson: JSON.stringify(parsed), customHtml: parsed.customHtml, updatedAt: now })
      .where(eq(documentTemplates.id, current.id))
      .run();
  } else {
    context.db.insert(documentTemplates)
      .values({
        id: randomUUID(),
        documentType,
        name: documentType,
        templateJson: JSON.stringify(parsed),  // keep for backward compat until full migration
        settingsJson: JSON.stringify(parsed),
        customHtml: parsed.customHtml,
        updatedAt: now,
      })
      .run();
  }
}

/**
 * Another document type borrowing the sales-invoice template takes its branding
 * (layout, colours, letterhead) but not its wording: a title such as
 * "COMMERCIAL INVOICE" or a "Bill To" label would mislabel a quote, credit note
 * or supplier document, so each type keeps its own default title and labels.
 */
function withoutDocumentWording(settings: TemplateSettings): TemplateSettings {
  return {
    ...settings,
    customDocumentTitle: "",
    customPartyLabel: "",
    customDescriptionLabel: "",
    customQuantityLabel: "",
    customUnitPriceLabel: "",
    customDiscountLabel: "",
    customAmountLabel: "",
    customTaxLabel: "",
    customTotalLabel: "",
  };
}

/**
 * Where a document type's design comes from:
 * "own" – saved for this type; "shared" – follows the Sales invoice design;
 * "default" – nothing saved yet, the built-in design is used.
 */
export type TemplateSource = "own" | "shared" | "default";

export function getTemplateSource(businessId: string, userId: string, documentType: string): TemplateSource {
  const db = getBusinessDb(businessId, userId).db;
  const has = (type: string) =>
    Boolean(db.select({ id: documentTemplates.id }).from(documentTemplates).where(eq(documentTemplates.documentType, type)).get());
  if (has(documentType)) return "own";
  if (documentType !== "sales-invoice" && has("sales-invoice")) return "shared";
  return "default";
}

/** Document types that have a design of their own (not following the invoice design). */
export function listCustomizedTemplateTypes(businessId: string, userId: string): string[] {
  const db = getBusinessDb(businessId, userId).db;
  return db
    .select({ documentType: documentTemplates.documentType })
    .from(documentTemplates)
    .all()
    .map((row) => row.documentType);
}

/** Removes a type's own design so it follows the Sales invoice design again. */
export function revertToSharedTemplate(businessId: string, userId: string, documentType: string) {
  assertBusinessAdministrator(businessId, userId);
  if (documentType === "sales-invoice") throw new Error("The Sales invoice design is the shared design.");
  getBusinessDb(businessId, userId).db.delete(documentTemplates).where(eq(documentTemplates.documentType, documentType)).run();
}

/** Every other document type drops its own design and follows the Sales invoice design. Returns how many were reset. */
export function applyInvoiceDesignToAll(businessId: string, userId: string): number {
  assertBusinessAdministrator(businessId, userId);
  const { sqlite } = getBusinessDb(businessId, userId);
  return sqlite.prepare("DELETE FROM document_templates WHERE document_type <> 'sales-invoice'").run().changes;
}

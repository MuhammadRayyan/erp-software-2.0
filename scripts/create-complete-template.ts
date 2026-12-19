/**
 * Adds a PDF template named "Complete" to a business, or refreshes the one it
 * has: the Complete starting design (layout/parts.ts: Modern with every
 * print field on, both signatures and page numbers), offered for all
 * documents, to check every document type with everything showing. Done as
 * the business owner, so it is in the business activity log like any template
 * change.
 *
 *   npx tsx --env-file=.env --import ./scripts/server-only-node.mjs scripts/create-complete-template.ts <businessId>
 */
import { pathToFileURL } from "node:url";
import { eq } from "drizzle-orm";
import { getSystemDb } from "../src/core/db/system";
import { businesses } from "../src/core/db/system-schema";
import { presetByKey, presetPage } from "../src/modules/document-templates/layout/parts";
import {
  createDocumentTemplate,
  getDocumentTemplate,
  listTemplates,
  saveDocumentTemplateSettings,
  setTemplateDocumentTypes,
} from "../src/modules/document-templates/template-service";
import type { TemplateSettings } from "../src/modules/document-templates/template-settings";

export const COMPLETE_TEMPLATE_NAME = "Complete";

/** Creates or refreshes the "Complete" template as `userId`; returns its id and whether it was new. */
export function upsertCompleteTemplate(businessId: string, userId: string): { id: string; created: boolean } {
  const existing = listTemplates(businessId, userId).find((template) => !template.isBuiltin && template.name === COMPLETE_TEMPLATE_NAME);
  if (!existing) {
    return { id: createDocumentTemplate(businessId, userId, { name: COMPLETE_TEMPLATE_NAME, preset: "complete", documentTypes: [] }), created: true };
  }
  const current = getDocumentTemplate(businessId, userId, existing.id)!;
  const preset = presetByKey("complete");
  const settings: TemplateSettings = { ...current.settings, ...preset.look, templateType: "layout", layout: presetPage(preset.key) as TemplateSettings["layout"] };
  saveDocumentTemplateSettings(businessId, userId, existing.id, settings);
  if (existing.documentTypes.length) setTemplateDocumentTypes(businessId, userId, existing.id, []);
  return { id: existing.id, created: false };
}

function main() {
  const businessId = process.argv[2];
  if (!businessId) throw new Error("Usage: create-complete-template.ts <businessId>");
  const business = getSystemDb().select({ name: businesses.name, ownerUserId: businesses.ownerUserId }).from(businesses).where(eq(businesses.id, businessId)).get();
  if (!business?.ownerUserId) throw new Error(`No business ${businessId} with an owner.`);
  const { id, created } = upsertCompleteTemplate(businessId, business.ownerUserId);
  console.log(`${created ? "Created" : "Refreshed"} the "${COMPLETE_TEMPLATE_NAME}" template (${id}) in ${business.name}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

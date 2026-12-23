"use server";

import { assertBusinessAdministrator } from "@/core/permissions/mutation-permissions";
import { actionErrorMessage } from "@/lib/action-result";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requirePermission } from "@/core/permissions/require-module";
import { getDocumentPdfModule } from "@/core/permissions/document-pdf-access";
import {
  changeDocumentTemplate,
  createDocumentTemplate,
  deleteDocumentTemplate,
  renameDocumentTemplate,
  saveDocumentTemplateSettings,
  setDocumentFieldOverrides,
  setTemplateDefault,
  setTemplateDocumentTypes,
} from "./template-service";
import { FIELD_KEY_PATTERN, FIELD_OVERRIDES_MAX_KEYS } from "./field-overrides";
import { PRINT_OPTIONS, type PrintOption, type PrintOptionChoices } from "./print-fields";
import { GAP_CHOICES_MAX_KEYS, GAP_KEY_PATTERN, SECTION_GAP_MAX, SPACE_ABOVE_MAX, type GapChoices } from "./layout/spacing";

export type SettingsResult = { error?: string };

const idSchema = z.string().trim().min(1).max(100);
const typesSchema = z.array(z.string().max(40)).max(40);
const fieldChoicesSchema = z
  .record(z.string().regex(FIELD_KEY_PATTERN), z.boolean())
  .refine((fields) => Object.keys(fields).length <= FIELD_OVERRIDES_MAX_KEYS, `A document can change up to ${FIELD_OVERRIDES_MAX_KEYS} fields.`)
  .nullable();
/** One print option's values: a whole number in its range, or one of its choices. */
const optionValueSchema = (option: PrintOption) =>
  option.kind === "number" ? z.number().int().min(option.min).max(option.max) : z.enum(option.choices.map((choice) => choice.value) as [string, ...string[]]);
/** A document's print option choices: the options print-fields.ts knows, each one of its values (null: back to the template's). */
const optionChoicesSchema = z
  .object(Object.fromEntries(PRINT_OPTIONS.map((option) => [option.key, optionValueSchema(option).optional()])))
  .strict()
  .nullable()
  .optional();
/** A document's spacing: part id (or "<id>:between") → whole points in range (null: back to the template's). */
const gapChoicesSchema = z
  .record(z.string().regex(GAP_KEY_PATTERN), z.number().int().min(0).max(SPACE_ABOVE_MAX))
  .refine((gaps) => Object.keys(gaps).length <= GAP_CHOICES_MAX_KEYS, `A document can change the space of up to ${GAP_CHOICES_MAX_KEYS} parts.`)
  .refine((gaps) => Object.entries(gaps).every(([key, value]) => !key.endsWith(":between") || value <= SECTION_GAP_MAX), `The space between sections is at most ${SECTION_GAP_MAX} pt.`)
  .nullable()
  .optional();
const createTemplateSchema = z.object({
  name: z.string().max(60),
  copyFromId: idSchema.nullable().optional(),
  preset: z.string().max(40).nullable().optional(),
});

/** Anyone who can open Settings creates templates and changes their own (the service checks who owns one). */
async function requireTemplateUser(businessId: string) {
  const { user } = await requirePermission(businessId, "settings", "view");
  return user;
}

async function requireTemplateAdmin(businessId: string) {
  const { user } = await requirePermission(businessId, "settings", "edit");
  assertBusinessAdministrator(businessId, user.id);
  return user;
}

function revalidateTemplates(businessId: string) {
  revalidatePath(`/b/${businessId}/settings/document-templates`, "layout");
}

/** Clones a template under a new name; returns the new template's id. */
export async function createDocumentTemplateAction(businessId: string, input: unknown): Promise<SettingsResult & { id?: string }> {
  try {
    const user = await requireTemplateUser(businessId);
    const id = createDocumentTemplate(businessId, user.id, createTemplateSchema.parse(input));
    revalidateTemplates(businessId);
    return { id };
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not create the template.") };
  }
}

export async function renameDocumentTemplateAction(businessId: string, templateId: string, name: string): Promise<SettingsResult> {
  try {
    const user = await requireTemplateUser(businessId);
    renameDocumentTemplate(businessId, user.id, idSchema.parse(templateId), z.string().max(60).parse(name));
    revalidateTemplates(businessId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not rename the template.") };
  }
}

/** Which document types a template is offered for ([] = all documents). */
export async function setTemplateDocumentTypesAction(businessId: string, templateId: string, documentTypes: string[]): Promise<SettingsResult> {
  try {
    const user = await requireTemplateUser(businessId);
    setTemplateDocumentTypes(businessId, user.id, idSchema.parse(templateId), typesSchema.parse(documentTypes));
    revalidateTemplates(businessId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not change where the template is used.") };
  }
}

/** Default template for all documents ("*") or one document type (null: same as all documents). */
export async function setTemplateDefaultAction(businessId: string, scope: string, templateId: string | null): Promise<SettingsResult> {
  try {
    const user = await requireTemplateAdmin(businessId);
    setTemplateDefault(businessId, user.id, z.string().max(40).parse(scope), templateId === null ? null : idSchema.parse(templateId));
    revalidateTemplates(businessId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not change the default template.") };
  }
}

export async function deleteDocumentTemplateAction(businessId: string, templateId: string): Promise<SettingsResult & { documentsReset?: number }> {
  try {
    const user = await requireTemplateUser(businessId);
    const { documentsReset } = deleteDocumentTemplate(businessId, user.id, idSchema.parse(templateId));
    revalidateTemplates(businessId);
    return { documentsReset };
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not delete the template.") };
  }
}

export async function saveDocumentTemplateSettingsAction(businessId: string, templateId: string, settings: unknown): Promise<SettingsResult> {
  try {
    const user = await requireTemplateUser(businessId);
    saveDocumentTemplateSettings(businessId, user.id, idSchema.parse(templateId), settings);
    revalidateTemplates(businessId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not save the template.") };
  }
}

/** Changes which template one document prints with. */
export async function changeDocumentTemplateAction(
  businessId: string,
  documentType: string,
  documentId: string,
  templateId: string,
): Promise<SettingsResult> {
  try {
    const documentModule = getDocumentPdfModule(documentType);
    if (!documentModule) throw new Error("This document type has no templates.");
    const { user } = await requirePermission(businessId, documentModule, "edit");
    changeDocumentTemplate(businessId, user.id, documentType, idSchema.parse(documentId), idSchema.parse(templateId));
    revalidatePath(`/b/${businessId}`, "layout");
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not change the template.") };
  }
}

/**
 * Which PDF fields one document prints differently from its template, its
 * print options and its spacing (null fields and no options or gaps: back to
 * the template).
 */
export async function setDocumentFieldOverridesAction(
  businessId: string,
  documentType: string,
  documentId: string,
  fields: Record<string, boolean> | null,
  options?: PrintOptionChoices | null,
  gaps?: GapChoices | null,
): Promise<SettingsResult> {
  try {
    const documentModule = getDocumentPdfModule(documentType);
    if (!documentModule) throw new Error("This document type has no templates.");
    const { user } = await requirePermission(businessId, documentModule, "edit");
    setDocumentFieldOverrides(businessId, user.id, documentType, idSchema.parse(documentId), fieldChoicesSchema.parse(fields), optionChoicesSchema.parse(options), gapChoicesSchema.parse(gaps));
    revalidatePath(`/b/${businessId}`, "layout");
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not change the PDF fields.") };
  }
}

import { isPriceRequest } from "@/modules/purchase-quotes/price-request";
import { assertAccountWritable, assertBusinessAdministrator, assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { assertAccountFeature, getBusinessAccess } from "@/core/permissions/permissions";
import { getDocumentPdfModule } from "@/core/permissions/document-pdf-access";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { recordChanges, whatChanged } from "@/modules/activity-log/what-changed";
import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { canPrint, templateTypeOf } from "./document-capabilities";
import { TYPE_LABELS } from "./template-labels";
import { PAGE_MODEL, normalizeTemplateSettings, pageModelOf, presetPage, presetByKey } from "./layout/parts";
import { logger } from "@/core/logger";
import { BUILTIN_TYPE_FIELDS, PRINT_FIELDS_VERSION, PRINT_OPTIONS, applyFieldChoices, applyTypeFields, fieldStates, printOptionValue, type PrintOptionChoices } from "./print-fields";
import { gapLabels, templateGaps, type GapChoices } from "./layout/spacing";
import {
  applyOverrides,
  describeFieldChoiceChanges,
  parseFieldOverrides,
  pruneFieldChoices,
  pruneGapChoices,
  prunePrintOptions,
  serializeFieldOverrides,
  type FieldChoices,
  type FieldOverrides,
} from "./field-overrides";
import {
  defaultSettings,
  settingsForDocumentType,
  templateSettingsSchema,
  withLegacyRowHeight,
  withTypeWording,
  type TemplateSettings,
} from "./template-settings";

/**
 * PDF templates (schema v67). Templates are shared by all document types: a
 * locked built-in "Standard" template, plus templates the business clones from
 * it, each offered for all documents or only some types. Defaults: one for all
 * documents ("*") and optional per-type overrides. A document records the
 * template it was created with (document_template_choices), copied from the
 * document it came from when there is one, so later default changes do not
 * change how it looks. Documents created before v67 have no record: they
 * follow the current default until they are next saved.
 *
 * A document prints with: its recorded template → its type's default → the
 * all-documents default → Standard. Title and labels are per document type
 * inside the template (settingsForDocumentType), and so are the few fields
 * with a default of their own on a type (print-fields.ts applyTypeFields).
 *
 * A refund, and money in or out of a bank account, print with the templates of
 * payments or receipts (templateTypeOf). Their recorded template and field
 * choices are kept under that type, by their own document id.
 */

/** Document types that print with templates. */
export const TEMPLATE_DOCUMENT_TYPES = [
  "sales-quote",
  "sales-order",
  "sales-proforma",
  "sales-invoice",
  "sales-credit-note",
  "sales-receipt",
  "delivery-note",
  "purchase-quote",
  "purchase-order",
  "purchase-proforma",
  "purchase-invoice",
  "debit-note",
  "supplier-payment",
  "goods-receipt",
  "payslip",
  "employee-advance",
  "customer-statement",
  "supplier-statement",
] as const;
type TemplateDocumentType = (typeof TEMPLATE_DOCUMENT_TYPES)[number];

/** The built-in template's fixed id. */
export const BUILTIN_TEMPLATE_ID = "standard";
/** Defaults key for "all documents". */
const ALL_DOCUMENTS = "*";
const TEMPLATE_NAME_MAX = 60;

function isTemplateDocumentType(value: string): value is TemplateDocumentType {
  return (TEMPLATE_DOCUMENT_TYPES as readonly string[]).includes(value);
}

type TemplateRow = {
  id: string;
  name: string;
  is_builtin: number;
  document_types: string;
  created_by: string | null;
  settings_json: string | null;
};

export type DocumentTemplateSummary = {
  id: string;
  name: string;
  isBuiltin: boolean;
  /** Document types it is offered for; empty = all documents. */
  documentTypes: string[];
  layout: TemplateSettings["templateType"];
};

function parseTypes(json: string): string[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === "string" && isTemplateDocumentType(t)) : [];
  } catch {
    return [];
  }
}

function parseSettings(json: string | null | undefined): TemplateSettings | null {
  if (!json) return null;
  try {
    // Row height saved as Compact / Normal / Roomy reads as its row padding (template-settings.ts).
    return templateSettingsSchema.parse(withLegacyRowHeight(JSON.parse(json)));
  } catch {
    return null;
  }
}

/** The built-in design: always in the current print-field version (new fields on). */
const CURRENT_DEFAULTS: TemplateSettings = { ...defaultSettings, fieldsVersion: PRINT_FIELDS_VERSION, typeFields: BUILTIN_TYPE_FIELDS };

/** The stored settings of a template (the built-in one is always the built-in design). */
function storedSettings(row: TemplateRow): TemplateSettings {
  // Every design is read as the one page model (layout/parts.ts): older
  // Designer and Standard designs are converted as they are read.
  if (row.is_builtin) return normalizeTemplateSettings(CURRENT_DEFAULTS);
  return normalizeTemplateSettings(parseSettings(row.settings_json) ?? CURRENT_DEFAULTS);
}

/**
 * The page model and print-field version a template was saved in (before
 * reading converts it): the editor names what its first save changes.
 * Custom HTML templates and the built-in one count as current.
 */
export type StoredTemplateVersion = { pageModel: number; fieldsVersion: number };

function storedVersion(row: TemplateRow): StoredTemplateVersion {
  const current = { pageModel: PAGE_MODEL, fieldsVersion: PRINT_FIELDS_VERSION };
  if (row.is_builtin) return current;
  const parsed = parseSettings(row.settings_json);
  if (!parsed) return current;
  const fieldsVersion = parsed.fieldsVersion ?? 0;
  if (parsed.templateType === "custom-html") return { pageModel: PAGE_MODEL, fieldsVersion };
  return { pageModel: parsed.templateType === "layout" && parsed.layout ? pageModelOf(parsed.layout as never) : 0, fieldsVersion };
}

function summary(row: TemplateRow): DocumentTemplateSummary {
  return {
    id: row.id,
    name: row.name,
    isBuiltin: Boolean(row.is_builtin),
    documentTypes: parseTypes(row.document_types),
    layout: storedSettings(row).templateType,
  };
}

function offeredFor(row: TemplateRow, documentType: string) {
  const types = parseTypes(row.document_types);
  return types.length === 0 || types.includes(documentType);
}

function cleanName(name: string) {
  const trimmed = name.replace(/\s+/g, " ").trim();
  if (!trimmed) throw new Error("Enter a name for the template.");
  if (trimmed.length > TEMPLATE_NAME_MAX) throw new Error(`Template names can be up to ${TEMPLATE_NAME_MAX} characters.`);
  return trimmed;
}

function cleanTypes(types: readonly string[]): string[] {
  const unique = [...new Set(types)];
  for (const type of unique) if (!isTemplateDocumentType(type)) throw new Error("Unknown document type.");
  return TEMPLATE_DOCUMENT_TYPES.filter((type) => unique.includes(type));
}

function assertType(documentType: string): asserts documentType is TemplateDocumentType {
  if (!isTemplateDocumentType(documentType)) throw new Error("This document type has no templates.");
}

function row(sqlite: Database.Database, templateId: string) {
  return sqlite.prepare("SELECT id, name, is_builtin, document_types, created_by, settings_json FROM document_templates WHERE id = ?").get(templateId) as
    | TemplateRow
    | undefined;
}

function requireRow(sqlite: Database.Database, templateId: string) {
  const found = row(sqlite, templateId);
  if (!found) throw new Error("That template no longer exists.");
  return found;
}

function isAdministrator(businessId: string, userId: string) {
  return getBusinessAccess(businessId, userId)?.membership.role === "administrator";
}

/** The person who created a template, and administrators, may change it; the built-in one never. */
function canChange(businessId: string, userId: string, template: Pick<TemplateRow, "is_builtin" | "created_by">) {
  if (template.is_builtin) return false;
  return template.created_by === userId || isAdministrator(businessId, userId);
}

function requireEditable(sqlite: Database.Database, templateId: string, businessId: string, userId: string) {
  const found = requireRow(sqlite, templateId);
  if (found.is_builtin) throw new Error("The built-in template cannot be changed. Duplicate it to make your own.");
  if (!canChange(businessId, userId, found)) {
    throw new Error(`PERMISSION_DENIED: Only the person who created ${found.name}, or an administrator, can change it. Duplicate it to make your own.`);
  }
  return found;
}

// ---------------------------------------------------------------------------
// Resolution

function defaultsMap(sqlite: Database.Database): Map<string, string> {
  const rows = sqlite.prepare("SELECT document_type, template_id FROM document_template_defaults").all() as { document_type: string; template_id: string }[];
  return new Map(rows.map((r) => [r.document_type, r.template_id]));
}

/** The template new documents of a type get: its own default, else the all-documents default, else Standard. */
function defaultTemplateId(sqlite: Database.Database, documentType: string): string {
  const defaults = defaultsMap(sqlite);
  return defaults.get(documentType) ?? defaults.get(ALL_DOCUMENTS) ?? BUILTIN_TEMPLATE_ID;
}

type ChoiceRow = { template_id: string; overrides_json: string | null };

/** A statement of account is not saved, so it has no choices of its own: it prints with its type's default template. */
function choiceRowOf(sqlite: Database.Database, documentType: string, documentId: string): ChoiceRow | null {
  if (canPrint(documentType, "statement")) return null;
  const found = sqlite
    .prepare("SELECT template_id, overrides_json FROM document_template_choices WHERE document_type = ? AND document_id = ?")
    .get(documentType, documentId) as ChoiceRow | undefined;
  return found ?? null;
}

function choiceOf(sqlite: Database.Database, documentType: string, documentId: string): string | null {
  return choiceRowOf(sqlite, documentType, documentId)?.template_id ?? null;
}

/** A choice row's field overrides; unreadable JSON prints as the template (logged, never thrown). */
function overridesOf(choice: ChoiceRow | null, context: { businessId: string; documentType: string; documentId: string }): FieldOverrides | null {
  if (!choice?.overrides_json) return null;
  const overrides = parseFieldOverrides(choice.overrides_json);
  if (!overrides) {
    logger.warn("Unreadable PDF field overrides ignored", { businessId: context.businessId, metadata: { documentType: context.documentType, documentId: context.documentId } });
  }
  return overrides;
}

/** The template a document prints with (see the module comment). */
function resolveTemplateId(sqlite: Database.Database, documentType: string, documentId?: string | null): string {
  return (documentId ? choiceOf(sqlite, documentType, documentId) : null) ?? defaultTemplateId(sqlite, documentType);
}

function settingsOf(sqlite: Database.Database, templateId: string, documentType: string): TemplateSettings {
  const found = row(sqlite, templateId) ?? row(sqlite, BUILTIN_TEMPLATE_ID);
  return applyTypeFields(settingsForDocumentType(found ? storedSettings(found) : normalizeTemplateSettings(CURRENT_DEFAULTS), documentType), documentType);
}

/** What a request for prices leaves off its paper. */
const WITHOUT_PRICES = { "lines.unit-price": false, "lines.discount": false, "lines.vat": false, "lines.amount": false, "totals.totals": false };

function asksForPrices(sqlite: Database.Database, documentType: string, documentId: string) {
  if (documentType !== "purchase-quote") return false;
  const totalMinor = sqlite.prepare("SELECT total_minor FROM purchase_quotes WHERE id = ?").pluck().get(documentId) as number | undefined;
  return totalMinor !== undefined && isPriceRequest({ totalMinor });
}

/**
 * Settings one document prints with: its template, then its own field
 * choices (field-overrides.ts). Every print path comes through here: the
 * single PDF, the batch worker, the email attachment and the paper view.
 */
export function getDocumentTemplateSettings(businessId: string, userId: string, requestedType: string, documentId: string): TemplateSettings {
  const { sqlite } = getBusinessDb(businessId, userId);
  const documentType = templateTypeOf(requestedType);
  const choice = choiceRowOf(sqlite, documentType, documentId);
  const settings = settingsOf(sqlite, choice?.template_id ?? defaultTemplateId(sqlite, documentType), documentType);
  return applyOverrides(asksForPrices(sqlite, documentType, documentId) ? applyFieldChoices(settings, WITHOUT_PRICES) : settings, overridesOf(choice, { businessId, documentType, documentId }));
}

/** Settings a new document of a type would print with (its default template). */
export function getTemplateSettings(businessId: string, userId: string, documentType: string = "sales-invoice"): TemplateSettings {
  const { sqlite } = getBusinessDb(businessId, userId);
  const type = templateTypeOf(documentType);
  return settingsOf(sqlite, defaultTemplateId(sqlite, type), type);
}

/** Templates offered on a document of this type, and the one it uses. */
export function getDocumentTemplateOptions(businessId: string, userId: string, requestedType: string, documentId?: string | null) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const documentType = templateTypeOf(requestedType);
  if (!isTemplateDocumentType(documentType)) return { templates: [], selectedId: null as string | null };
  const defaultId = defaultTemplateId(sqlite, documentType);
  const templates = (sqlite.prepare("SELECT id, name, is_builtin, document_types, created_by, settings_json FROM document_templates ORDER BY is_builtin DESC, name COLLATE NOCASE").all() as TemplateRow[])
    .filter((t) => offeredFor(t, documentType))
    .map((t) => ({ id: t.id, name: t.name, isDefault: t.id === defaultId }));
  return { templates, selectedId: resolveTemplateId(sqlite, documentType, documentId) };
}

// ---------------------------------------------------------------------------
// The template a document uses

/**
 * Records the template of a document being saved, inside the caller's
 * transaction, unless it already has one. It takes the template of the first
 * source document (the quote an order came from, the revision it replaces…)
 * that has one offered for this type, else the type's default.
 */
export function recordDocumentTemplateInTransaction(
  sqlite: Database.Database,
  requestedType: string,
  documentId: string,
  sources: { documentType: string; documentId: string | null | undefined }[] = [],
  options: { copyFieldOverrides?: boolean } = {},
) {
  const documentType = templateTypeOf(requestedType);
  if (!isTemplateDocumentType(documentType) || choiceOf(sqlite, documentType, documentId)) return;
  let templateId: string | null = null;
  let overridesJson: string | null = null;
  for (const source of sources) {
    if (!source.documentId) continue;
    const candidate = choiceRowOf(sqlite, source.documentType, source.documentId);
    const candidateRow = candidate ? row(sqlite, candidate.template_id) : undefined;
    if (candidate && candidateRow && offeredFor(candidateRow, documentType)) {
      templateId = candidateRow.id;
      // A conversion (quote → order → invoice) never carries the source's own
      // field choices; a copy of the same document (a revision) asks for them.
      if (options.copyFieldOverrides && source.documentType === documentType) overridesJson = copyableOverrides(candidate);
      break;
    }
  }
  setChoice(sqlite, documentType, documentId, templateId ?? defaultTemplateId(sqlite, documentType));
  if (overridesJson) setOverridesJson(sqlite, documentType, documentId, overridesJson);
}

/** A choice's overrides as they are copied: readable ones re-serialised, unreadable ones dropped. */
function copyableOverrides(choice: ChoiceRow): string | null {
  const overrides = parseFieldOverrides(choice.overrides_json);
  return overrides ? JSON.stringify(overrides) : null;
}

function setOverridesJson(sqlite: Database.Database, documentType: string, documentId: string, overridesJson: string | null) {
  sqlite
    .prepare("UPDATE document_template_choices SET overrides_json = ? WHERE document_type = ? AND document_id = ?")
    .run(overridesJson, documentType, documentId);
}

/** Records a document's template; its field overrides, if any, stay (base keeps the template they were made on). */
function setChoice(sqlite: Database.Database, documentType: string, documentId: string, templateId: string) {
  sqlite
    .prepare(`
      INSERT INTO document_template_choices (document_type, document_id, template_id, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(document_type, document_id) DO UPDATE SET template_id = excluded.template_id, updated_at = excluded.updated_at
    `)
    .run(documentType, documentId, templateId, new Date().toISOString());
}

const DOCUMENT_TABLES: Record<string, { table: string; number: string; entity: string } | undefined> = {
  "sales-invoice": { table: "sales_invoices", number: "invoice_number", entity: "sales_invoice" },
  "sales-quote": { table: "sales_quotes", number: "quote_number", entity: "sales_quote" },
  "sales-order": { table: "sales_orders", number: "order_number", entity: "sales_order" },
  "sales-proforma": { table: "sales_proformas", number: "proforma_number", entity: "sales_proforma" },
  "purchase-proforma": { table: "purchase_proformas", number: "proforma_number", entity: "purchase_proforma" },
  "sales-credit-note": { table: "sales_credit_notes", number: "credit_note_number", entity: "sales_credit_note" },
  "delivery-note": { table: "delivery_notes", number: "delivery_number", entity: "delivery_note" },
  "purchase-quote": { table: "purchase_quotes", number: "quote_number", entity: "purchase_quote" },
  "purchase-order": { table: "purchase_orders", number: "order_number", entity: "purchase_order" },
  "purchase-invoice": { table: "purchase_invoices", number: "internal_number", entity: "purchase_invoice" },
  "debit-note": { table: "debit_notes", number: "debit_note_number", entity: "debit_note" },
  "goods-receipt": { table: "goods_receipts", number: "receipt_number", entity: "goods_receipt" },
  "sales-receipt": { table: "receipts", number: "receipt_number", entity: "receipt" },
  "supplier-payment": { table: "supplier_payments", number: "payment_number", entity: "supplier_payment" },
  "customer-refund": { table: "customer_refunds", number: "refund_number", entity: "customer_refund" },
  "supplier-refund": { table: "supplier_refunds", number: "refund_number", entity: "supplier_refund" },
  payslip: { table: "payslips", number: "payslip_number", entity: "payslip" },
  "employee-advance": { table: "employee_advances", number: "advance_number", entity: "employee_advance" },
};

/** Where a saved document lives. A statement is not saved and a bank transaction has no choices of its own: their look is their default template's. */
function savedDocument(documentType: string) {
  const target = DOCUMENT_TABLES[documentType];
  if (!target) throw new Error("This document prints with its default template. Change it in Settings > PDF templates.");
  return target;
}

/**
 * Changes the template of an existing document, posted ones included: a
 * template only changes how it looks, never its amounts or ledger. Needs edit
 * permission on the document's module; recorded in the activity log.
 */
export function changeDocumentTemplate(businessId: string, userId: string, requestedType: string, documentId: string, templateId: string) {
  const documentType = templateTypeOf(requestedType);
  assertType(documentType);
  const documentModule = getDocumentPdfModule(requestedType);
  if (!documentModule) throw new Error("This document type has no templates.");
  assertMutationPermission(businessId, userId, documentModule, "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const target = savedDocument(requestedType);
  const document = sqlite.prepare(`SELECT ${target.number} AS number FROM ${target.table} WHERE id = ?`).get(documentId) as
    | { number: string | null }
    | undefined;
  if (!document) throw new Error("Document not found.");
  const template = row(sqlite, templateId);
  if (!template || !offeredFor(template, documentType)) throw new Error("That template is not available for this document.");
  sqlite.transaction(() => setChoice(sqlite, documentType, documentId, templateId)).immediate();
  recordActivity(businessId, {
    userId,
    action: "updated",
    entityType: target.entity,
    entityId: documentId,
    entityNumber: document.number,
    summary: `PDF template changed to "${template.name}"`,
    details: { templateId },
    sqlite,
  });
}

// ---------------------------------------------------------------------------
// A document's own field choices (field-overrides.ts)

export type DocumentFieldOverridesState = {
  overrides: FieldOverrides | null;
  /** The template the document prints with, and a hash of its settings (for "changed since"). */
  templateId: string | null;
  templateStamp: string | null;
  /** What the template itself shows, per print field this document type can print and the template has somewhere for. */
  templateFields: Record<string, boolean>;
  /** The template's print options as they print (none on custom HTML). */
  templateOptions: PrintOptionChoices;
  /** The template's spacing, per shown part (layout/spacing.ts templateGaps; none on custom HTML). */
  templateGaps: GapChoices;
};

/**
 * A short hash of a template's stored settings: what a document's field
 * choices were made against. Renaming a template or changing where it is
 * used leaves it as it is; the built-in template changes only with the
 * registry version.
 */
function templateStamp(sqlite: Database.Database, templateId: string): string | null {
  const found = row(sqlite, templateId);
  if (!found) return null;
  const source = found.is_builtin ? `builtin:${PRINT_FIELDS_VERSION}` : (found.settings_json ?? "");
  return createHash("sha256").update(source).digest("hex").slice(0, 16);
}

/** A document's field choices and its template's last change. Types without templates have none. */
export function getDocumentFieldOverrides(businessId: string, userId: string, requestedType: string, documentId: string): DocumentFieldOverridesState {
  const documentType = templateTypeOf(requestedType);
  if (!isTemplateDocumentType(documentType)) return { overrides: null, templateId: null, templateStamp: null, templateFields: {}, templateOptions: {}, templateGaps: {} };
  const { sqlite } = getBusinessDb(businessId, userId);
  const choice = choiceRowOf(sqlite, documentType, documentId);
  const templateId = choice?.template_id ?? defaultTemplateId(sqlite, documentType);
  const settings = settingsOf(sqlite, templateId, documentType);
  const states = fieldStates(settings, documentType);
  return {
    overrides: overridesOf(choice, { businessId, documentType, documentId }),
    templateId,
    templateStamp: templateStamp(sqlite, templateId),
    templateFields: Object.fromEntries(Object.entries(states).filter(([, state]) => state.available).map(([key, state]) => [key, state.on])),
    templateOptions: settings.templateType === "layout" ? Object.fromEntries(PRINT_OPTIONS.map((option) => [option.key, printOptionValue(settings, option)])) : {},
    templateGaps: settings.templateType === "layout" ? templateGaps(settings) : {},
  };
}

/**
 * Sets which PDF fields one document prints differently from its template,
 * its print options (row height, filling the page) and the space between the
 * parts of its page (layout/spacing.ts). Null fields and no options or gaps:
 * back to the template; options or gaps left out (undefined) keep the ones
 * stored. Gaps are kept only for parts shown on the template, and only where
 * they differ from it. Posted documents and submitted e-invoices included: this only
 * changes how the PDF looks, never the document, its e-invoice or its
 * ledger. Needs edit permission on the document's module, like changing its
 * template; recorded in the activity log. A document with no recorded
 * template gets one (the current default), so the choices stay tied to the
 * template they were made on.
 */
export function setDocumentFieldOverrides(
  businessId: string,
  userId: string,
  requestedType: string,
  documentId: string,
  fields: Record<string, unknown> | null,
  options?: Record<string, unknown> | null,
  gaps?: Record<string, unknown> | null,
) {
  const documentType = templateTypeOf(requestedType);
  assertType(documentType);
  const documentModule = getDocumentPdfModule(requestedType);
  if (!documentModule) throw new Error("This document type has no templates.");
  assertMutationPermission(businessId, userId, documentModule, "edit"); // also refuses a read-only account
  const choosing = [fields, options, gaps].some((choices) => Boolean(choices && Object.keys(choices).length > 0));
  // Print fields switched off for the account: a reset back to the template (null or no choices) is still allowed.
  if (choosing) assertAccountFeature(businessId, userId, "pdf.print_fields");
  const { sqlite } = getBusinessDb(businessId, userId);
  const target = savedDocument(requestedType);
  const document = sqlite.prepare(`SELECT ${target.number} AS number FROM ${target.table} WHERE id = ?`).get(documentId) as
    | { number: string | null }
    | undefined;
  if (!document) throw new Error("Document not found.");

  let before: FieldChoices = {};
  let after: FieldChoices = {};
  let optionsBefore: PrintOptionChoices = {};
  let optionsAfter: PrintOptionChoices = {};
  let gapsBefore: GapChoices = {};
  let gapsAfter: GapChoices = {};
  let labels: Record<string, string> = {};
  sqlite
    .transaction(() => {
      const choice = choiceRowOf(sqlite, documentType, documentId);
      const stored = parseFieldOverrides(choice?.overrides_json);
      before = stored?.fields ?? {};
      optionsBefore = stored?.options ?? {};
      gapsBefore = stored?.gaps ?? {};
      if (!choosing && !choice) return; // nothing recorded, nothing to reset
      const templateId = choice?.template_id ?? defaultTemplateId(sqlite, documentType);
      const settings = settingsOf(sqlite, templateId, documentType);
      // A custom HTML template has no fields: choices made on another template stay as they are (a reset still clears them).
      if (choosing && settings.templateType === "custom-html") throw new Error("This document's template is custom HTML, which has no fields to choose.");
      after = fields ? pruneFieldChoices(fields, { settings, documentType }) : {};
      // Options and gaps left out keep the stored ones (unless everything is reset).
      const keep = fields !== null;
      optionsAfter = prunePrintOptions(options === undefined && keep ? optionsBefore : options, { settings });
      gapsAfter = pruneGapChoices(gaps === undefined && keep ? gapsBefore : gaps, { settings });
      labels = gapLabels(settings);
      if (!choice && Object.keys(after).length === 0 && Object.keys(optionsAfter).length === 0 && Object.keys(gapsAfter).length === 0) return;
      const json = serializeFieldOverrides(after, {
        templateId,
        templateStamp: templateStamp(sqlite, templateId),
        fieldsVersion: PRINT_FIELDS_VERSION,
      }, optionsAfter, gapsAfter);
      if (!choice) setChoice(sqlite, documentType, documentId, templateId);
      sqlite
        .prepare("UPDATE document_template_choices SET overrides_json = ?, updated_at = ? WHERE document_type = ? AND document_id = ?")
        .run(json, new Date().toISOString(), documentType, documentId);
    })
    .immediate();

  const reset = Object.keys(after).length === 0 && Object.keys(optionsAfter).length === 0 && Object.keys(gapsAfter).length === 0;
  const changes = describeFieldChoiceChanges(before, after, requestedType, { before: optionsBefore, after: optionsAfter }, { before: gapsBefore, after: gapsAfter, labels });
  const hadChoices = [before, optionsBefore, gapsBefore].some((choices) => Object.keys(choices).length > 0);
  if (!changes && !(reset && hadChoices)) return; // saved again unchanged (the base is re-stamped), nothing to record
  recordActivity(businessId, {
    userId,
    action: "updated",
    entityType: target.entity,
    entityId: documentId,
    entityNumber: document.number,
    summary: reset ? "PDF fields reset to template" : `PDF fields changed: ${changes}`,
    details: { fields: after, ...(Object.keys(optionsAfter).length ? { options: optionsAfter } : {}), ...(Object.keys(gapsAfter).length ? { gaps: gapsAfter } : {}) },
    sqlite,
  });
}

// ---------------------------------------------------------------------------
// Managing templates (administrators)

export type TemplateListEntry = DocumentTemplateSummary & {
  /** "*" and/or document types this template is the default for. */
  defaultFor: string[];
  usedBy: number;
  /** Whether the viewer may edit, rename and delete it (its creator or an administrator). */
  canChange: boolean;
};

export function listTemplates(businessId: string, userId: string): TemplateListEntry[] {
  const { sqlite } = getBusinessDb(businessId, userId);
  const defaults = defaultsMap(sqlite);
  const usage = new Map(
    (sqlite.prepare("SELECT template_id, COUNT(*) AS n FROM document_template_choices GROUP BY template_id").all() as { template_id: string; n: number }[]).map((r) => [
      r.template_id,
      r.n,
    ]),
  );
  const allDefault = defaults.get(ALL_DOCUMENTS) ?? BUILTIN_TEMPLATE_ID;
  return (sqlite.prepare("SELECT id, name, is_builtin, document_types, created_by, settings_json FROM document_templates ORDER BY is_builtin DESC, name COLLATE NOCASE").all() as TemplateRow[]).map(
    (t) => ({
      ...summary(t),
      defaultFor: [
        ...(allDefault === t.id ? [ALL_DOCUMENTS] : []),
        ...[...defaults.entries()].filter(([type, id]) => type !== ALL_DOCUMENTS && id === t.id).map(([type]) => type),
      ],
      usedBy: usage.get(t.id) ?? 0,
      canChange: canChange(businessId, userId, t),
    }),
  );
}

/** A template with its stored settings (all document types' wording). */
export function getDocumentTemplate(businessId: string, userId: string, templateId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const found = row(sqlite, templateId);
  return found ? { ...summary(found), settings: storedSettings(found), storedVersion: storedVersion(found), canChange: canChange(businessId, userId, found) } : null;
}

/** Default template per document type ("*" = all documents; types without an override are absent). */
export function getTemplateDefaults(businessId: string, userId: string): Record<string, string> {
  const { sqlite } = getBusinessDb(businessId, userId);
  const defaults = Object.fromEntries(defaultsMap(sqlite));
  return { [ALL_DOCUMENTS]: BUILTIN_TEMPLATE_ID, ...defaults };
}

/** Business activity log entry for a change to a PDF template (never blocks the change). */
function logTemplate(businessId: string, userId: string, sqlite: Database.Database, action: "created" | "updated" | "deleted", templateId: string, summary: string, details?: Record<string, unknown>) {
  recordActivity(businessId, { userId, action, entityType: "settings", entityId: templateId, summary, details: { area: "pdf-templates", ...details }, sqlite });
}

/** Sets the default for all documents ("*") or for one type; null removes a type's override. */
export function setTemplateDefault(businessId: string, userId: string, scope: string, templateId: string | null) {
  assertBusinessAdministrator(businessId, userId);
  if (scope !== ALL_DOCUMENTS) assertType(scope);
  const { sqlite } = getBusinessDb(businessId, userId);
  if (!templateId) {
    if (scope === ALL_DOCUMENTS) throw new Error("Choose the template for all documents.");
    sqlite.prepare("DELETE FROM document_template_defaults WHERE document_type = ?").run(scope);
    logTemplate(businessId, userId, sqlite, "updated", scope, `Default PDF template for ${(TYPE_LABELS[scope] ?? scope).toLowerCase()}s cleared`);
    return;
  }
  const template = requireRow(sqlite, templateId);
  const types = parseTypes(template.document_types);
  if (scope === ALL_DOCUMENTS ? types.length > 0 : !offeredFor(template, scope)) {
    throw new Error(`${template.name} is not used for ${scope === ALL_DOCUMENTS ? "all documents" : (TYPE_LABELS[scope] ?? scope).toLowerCase() + "s"}.`);
  }
  sqlite
    .prepare(`
      INSERT INTO document_template_defaults (document_type, template_id, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(document_type) DO UPDATE SET template_id = excluded.template_id, updated_at = excluded.updated_at
    `)
    .run(scope, templateId, new Date().toISOString());
  logTemplate(businessId, userId, sqlite, "updated", templateId, `PDF template "${template.name}" set as the default for ${scope === ALL_DOCUMENTS ? "all documents" : (TYPE_LABELS[scope] ?? scope).toLowerCase() + "s"}`);
}

/**
 * A new template: a copy of another one (the built-in one included), or a
 * fresh page from one of the starting designs (layout/parts.ts), or a custom
 * HTML template. Returns the new id.
 */
export function createDocumentTemplate(
  businessId: string,
  userId: string,
  input: { name: string; copyFromId?: string | null; documentTypes?: readonly string[]; preset?: string | null },
): string {
  assertMutationPermission(businessId, userId, "settings", "view"); // anyone who can open Settings; requireEditable checks ownership
  assertAccountWritable(businessId, userId);
  const name = cleanName(input.name);
  const { sqlite } = getBusinessDb(businessId, userId);
  const source = requireRow(sqlite, input.copyFromId || BUILTIN_TEMPLATE_ID);
  const copied = storedSettings(source);
  // An unknown design name starts from the default design, stored under its real name.
  const preset = input.copyFromId || !input.preset || input.preset === "custom-html" ? null : presetByKey(input.preset);
  const settings: TemplateSettings = preset
    ? { ...copied, ...preset.look, templateType: "layout", layout: presetPage(preset.key) as TemplateSettings["layout"] }
    : !input.copyFromId && input.preset === "custom-html"
      ? { ...copied, templateType: "custom-html", layout: null }
      : copied;
  // A new custom HTML template (or a copy of one) needs the advanced editor; existing ones keep printing.
  if (settings.templateType === "custom-html") assertAccountFeature(businessId, userId, "pdf.advanced_editor");
  const types = input.documentTypes ? cleanTypes(input.documentTypes) : parseTypes(source.document_types);
  const id = randomUUID();
  const now = new Date().toISOString();
  sqlite
    .prepare(
      "INSERT INTO document_templates (id, name, is_builtin, document_types, created_by, settings_json, custom_html, created_at, updated_at) VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?)",
    )
    .run(id, name, JSON.stringify(types), userId, JSON.stringify(settings), settings.customHtml || null, now, now);
  logTemplate(businessId, userId, sqlite, "created", id, `PDF template "${name}" created`, input.copyFromId ? { copiedFrom: input.copyFromId } : { preset: preset?.key ?? input.preset ?? null });
  return id;
}

export function renameDocumentTemplate(businessId: string, userId: string, templateId: string, name: string) {
  assertMutationPermission(businessId, userId, "settings", "view"); // anyone who can open Settings; requireEditable checks ownership
  assertAccountWritable(businessId, userId);
  const { sqlite } = getBusinessDb(businessId, userId);
  const before = requireEditable(sqlite, templateId, businessId, userId);
  sqlite.prepare("UPDATE document_templates SET name = ?, updated_at = ? WHERE id = ?").run(cleanName(name), new Date().toISOString(), templateId);
  logTemplate(businessId, userId, sqlite, "updated", templateId, `PDF template "${before.name}" renamed to "${cleanName(name)}"`);
}

/**
 * Sets which document types a template is offered for ([] = all). Defaults and
 * documents of types it no longer covers go back to their type's default.
 */
export function setTemplateDocumentTypes(businessId: string, userId: string, templateId: string, documentTypes: readonly string[]) {
  assertMutationPermission(businessId, userId, "settings", "view"); // anyone who can open Settings; requireEditable checks ownership
  assertAccountWritable(businessId, userId);
  const { sqlite } = getBusinessDb(businessId, userId);
  const template = requireEditable(sqlite, templateId, businessId, userId);
  const types = cleanTypes(documentTypes);
  sqlite
    .transaction(() => {
      sqlite.prepare("UPDATE document_templates SET document_types = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(types), new Date().toISOString(), templateId);
      if (types.length === 0) return;
      const keep = JSON.stringify(types);
      sqlite.prepare("DELETE FROM document_template_defaults WHERE template_id = ? AND document_type NOT IN (SELECT value FROM json_each(?))").run(templateId, keep);
      const stale = sqlite
        .prepare("SELECT document_type, document_id FROM document_template_choices WHERE template_id = ? AND document_type NOT IN (SELECT value FROM json_each(?))")
        .all(templateId, keep) as { document_type: string; document_id: string }[];
      for (const choice of stale) setChoice(sqlite, choice.document_type, choice.document_id, defaultTemplateId(sqlite, choice.document_type));
    })
    .immediate();
  logTemplate(businessId, userId, sqlite, "updated", templateId, types.length ? `PDF template "${template.name}" used for ${types.map((t) => (TYPE_LABELS[t] ?? t).toLowerCase() + "s").join(", ")}` : `PDF template "${template.name}" used for all documents`, { documentTypes: types });
}

export function saveDocumentTemplateSettings(businessId: string, userId: string, templateId: string, settings: unknown) {
  assertMutationPermission(businessId, userId, "settings", "view"); // anyone who can open Settings; requireEditable checks ownership
  assertAccountWritable(businessId, userId);
  const parsed = templateSettingsSchema.parse(settings);
  const { sqlite } = getBusinessDb(businessId, userId);
  const template = requireEditable(sqlite, templateId, businessId, userId);
  // Custom HTML is part of the advanced editor: an HTML template keeps printing but its code is not saved while that is off.
  if (parsed.templateType === "custom-html" || storedSettings(template).templateType === "custom-html") {
    assertAccountFeature(businessId, userId, "pdf.advanced_editor");
  }
  sqlite
    .prepare("UPDATE document_templates SET settings_json = ?, custom_html = ?, updated_at = ? WHERE id = ?")
    .run(JSON.stringify(parsed), parsed.customHtml || null, new Date().toISOString(), templateId);
  const changes = whatChanged(recordChanges(storedSettings(template) as Record<string, unknown>, parsed as Record<string, unknown>), 4);
  logTemplate(businessId, userId, sqlite, "updated", templateId, `PDF template "${template.name}" saved: ${changes || "nothing changed"}`);
}

/**
 * Deletes a template. Documents that used it, and defaults that pointed at it,
 * go back to their type's default. Returns how many documents moved.
 */
export function deleteDocumentTemplate(businessId: string, userId: string, templateId: string): { documentsReset: number } {
  assertMutationPermission(businessId, userId, "settings", "view"); // anyone who can open Settings; requireEditable checks ownership
  assertAccountWritable(businessId, userId);
  const { sqlite } = getBusinessDb(businessId, userId);
  const template = requireEditable(sqlite, templateId, businessId, userId);
  let documentsReset = 0;
  sqlite
    .transaction(() => {
      const used = sqlite.prepare("SELECT document_type, document_id FROM document_template_choices WHERE template_id = ?").all(templateId) as {
        document_type: string;
        document_id: string;
      }[];
      sqlite.prepare("DELETE FROM document_template_defaults WHERE template_id = ?").run(templateId);
      for (const choice of used) setChoice(sqlite, choice.document_type, choice.document_id, defaultTemplateId(sqlite, choice.document_type));
      sqlite.prepare("DELETE FROM document_templates WHERE id = ?").run(templateId);
      documentsReset = used.length;
    })
    .immediate();
  logTemplate(businessId, userId, sqlite, "deleted", templateId, `PDF template "${template.name}" deleted${documentsReset ? `; ${documentsReset} document${documentsReset === 1 ? "" : "s"} moved to the default template` : ""}`);
  return { documentsReset };
}

/**
 * Saves the design a document type uses by default, for callers that think in
 * one design per type (imports, older tests). The Sales invoice design is the
 * all-documents default ("My design"); another type gets "<Type> design",
 * limited to that type. The wording is stored for that type only.
 */
export function saveTemplateSettings(businessId: string, userId: string, documentType: string, settings: unknown) {
  assertBusinessAdministrator(businessId, userId);
  assertType(documentType);
  const { sqlite } = getBusinessDb(businessId, userId);
  const scope = documentType === "sales-invoice" ? ALL_DOCUMENTS : documentType;
  const current = defaultsMap(sqlite).get(scope);
  const parsed = templateSettingsSchema.parse(settings);
  const existing = current ? row(sqlite, current) : undefined;
  const base = existing && !existing.is_builtin ? storedSettings(existing) : defaultSettings;
  const merged = withTypeWording({ ...parsed, typeWording: base.typeWording }, documentType);
  if (existing && !existing.is_builtin) {
    saveDocumentTemplateSettings(businessId, userId, existing.id, merged);
    return;
  }
  const id = createDocumentTemplate(businessId, userId, {
    name: scope === ALL_DOCUMENTS ? "My design" : `${TYPE_LABELS[documentType] ?? documentType} design`,
    documentTypes: scope === ALL_DOCUMENTS ? [] : [documentType],
  });
  saveDocumentTemplateSettings(businessId, userId, id, merged);
  setTemplateDefault(businessId, userId, scope, id);
}

/**
 * A copy of a document (duplicate, corrected copy) keeps the template of the one it
 * was copied from, and its own field choices.
 */
export function copyDocumentTemplate(businessId: string, userId: string, documentType: string, fromId: string, toId: string) {
  if (!isTemplateDocumentType(documentType)) return;
  const { sqlite } = getBusinessDb(businessId, userId);
  const source = choiceRowOf(sqlite, documentType, fromId);
  if (!source) return;
  sqlite.transaction(() => {
    setChoice(sqlite, documentType, toId, source.template_id);
    setOverridesJson(sqlite, documentType, toId, copyableOverrides(source));
  })();
}

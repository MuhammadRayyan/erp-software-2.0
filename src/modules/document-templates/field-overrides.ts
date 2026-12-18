import type { TemplateSettings } from "./template-settings";
import {
  PRINT_OPTIONS,
  applyFieldChoices,
  applyPrintOptions,
  cleanPrintOptionValue,
  fieldLabel,
  fieldStates,
  printFieldByKey,
  printOptionValue,
  printOptionValueLabel,
  type PrintOptionChoices,
} from "./print-fields";
import { LEGACY_ROW_HEIGHT_PADDING } from "./template-settings";
import { applyGaps, pruneGaps, wellFormedGaps, type GapChoices } from "./layout/spacing";

/**
 * A document's own choices of which PDF fields print, of the print options
 * (row height, filling the page; print-fields.ts PRINT_OPTIONS) and of the
 * space between the parts of its page (layout/spacing.ts), in business
 * schema v78 `document_template_choices.overrides_json`. Only differences
 * from the template are stored:
 *
 *   { "v": 1, "fields": { "lines.discount": false, "party.trn": true },
 *     "options": { "pageFill": "lines", "rowPadding": 9 },
 *     "gaps": { "TotalsPart-x": 40, "TermsPart-y:between": 20 },
 *     "base": { "templateId": "…", "templateStamp": "…", "fieldsVersion": 1 } }
 *
 * `options` and `gaps` are left out when there are none (choices saved
 * before them had none); `fields` may be empty when only they differ.
 *
 * `base` records the template and print-field registry the choices were made
 * against, so the document page can say when the template changed since.
 *
 * Reading never throws: bad, oversized or foreign JSON prints as the template.
 * Browser-safe (no server imports), so the per-document popover can share the
 * shape and limits.
 */

/** Most field choices one document can hold. */
export const FIELD_OVERRIDES_MAX_KEYS = 200;
/** A print field key: "company.address", "lines.discount". */
export const FIELD_KEY_PATTERN = /^[a-z][a-z0-9.\-]{0,60}$/;
/** Stored JSON longer than this is ignored (prints as the template). */
export const FIELD_OVERRIDES_MAX_JSON_LENGTH = 20_000;

export type FieldChoices = Record<string, boolean>;

export type FieldOverridesBase = {
  templateId: string;
  /** A hash of the template's settings when the choices were saved (renaming it or changing where it is used does not change it). */
  templateStamp: string | null;
  fieldsVersion: number;
};

export type FieldOverrides = {
  v: 1;
  fields: FieldChoices;
  /** Print option choices; absent when there are none. */
  options?: PrintOptionChoices;
  /** Spacing choices (layout/spacing.ts); absent when there are none. */
  gaps?: GapChoices;
  /** Null when the stored base was missing or unreadable. */
  base: FieldOverridesBase | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Well-formed choices only (valid key, boolean value), at most FIELD_OVERRIDES_MAX_KEYS. */
function wellFormedChoices(fields: Record<string, unknown>): FieldChoices {
  const clean: FieldChoices = {};
  let count = 0;
  for (const [key, value] of Object.entries(fields)) {
    if (count >= FIELD_OVERRIDES_MAX_KEYS) break;
    if (!FIELD_KEY_PATTERN.test(key) || typeof value !== "boolean") continue;
    clean[key] = value;
    count += 1;
  }
  return clean;
}

/**
 * Well-formed option choices only (a known option, a value it takes: a
 * number option's number kept in its range). Row height saved as Compact /
 * Normal / Roomy reads as its row padding (delete with the template shim,
 * template-settings.ts LEGACY_ROW_HEIGHT_PADDING).
 */
function wellFormedOptions(options: unknown): PrintOptionChoices {
  if (!isRecord(options)) return {};
  const given = { ...options };
  if (given.rowPadding === undefined && typeof given.rowHeight === "string" && Object.hasOwn(LEGACY_ROW_HEIGHT_PADDING, given.rowHeight)) given.rowPadding = LEGACY_ROW_HEIGHT_PADDING[given.rowHeight];
  const clean: Record<string, unknown> = {};
  for (const option of PRINT_OPTIONS) {
    const value = cleanPrintOptionValue(option, given[option.key]);
    if (value !== undefined) clean[option.key] = value;
  }
  return clean as PrintOptionChoices;
}

const some = (record: object | undefined) => Boolean(record && Object.keys(record).length);

function parseBase(value: unknown): FieldOverridesBase | null {
  if (!isRecord(value) || typeof value.templateId !== "string" || !value.templateId) return null;
  const fieldsVersion = typeof value.fieldsVersion === "number" && Number.isInteger(value.fieldsVersion) && value.fieldsVersion > 0 ? value.fieldsVersion : 1;
  return {
    templateId: value.templateId,
    templateStamp: typeof value.templateStamp === "string" ? value.templateStamp : null,
    fieldsVersion,
  };
}

/** A document's stored choices, or null (none, empty, or unreadable). Never throws. */
export function parseFieldOverrides(json: string | null | undefined): FieldOverrides | null {
  if (!json || json.length > FIELD_OVERRIDES_MAX_JSON_LENGTH) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.v !== 1) return null;
  const fields = isRecord(parsed.fields) ? wellFormedChoices(parsed.fields) : {};
  const options = wellFormedOptions(parsed.options);
  const gaps = wellFormedGaps(parsed.gaps);
  if (!some(fields) && !some(options) && !some(gaps)) return null;
  return { v: 1, fields, ...(some(options) ? { options } : {}), ...(some(gaps) ? { gaps } : {}), base: parseBase(parsed.base) };
}

/**
 * Choices as they are saved: only differences from the template. Malformed
 * keys, non-boolean values, keys the registry does not know for the
 * document type, fields the template has nowhere to print, and values equal
 * to the template's own are dropped. Throws only when more than
 * FIELD_OVERRIDES_MAX_KEYS are given.
 */
export function pruneFieldChoices(fields: Record<string, unknown>, context: { settings: TemplateSettings; documentType: string }): FieldChoices {
  if (Object.keys(fields).length > FIELD_OVERRIDES_MAX_KEYS) throw new Error(`A document can change up to ${FIELD_OVERRIDES_MAX_KEYS} fields.`);
  const states = fieldStates(context.settings, context.documentType);
  const clean: FieldChoices = {};
  for (const [key, value] of Object.entries(wellFormedChoices(fields))) {
    const state = Object.hasOwn(states, key) ? states[key] : undefined;
    if (state?.available && state.on !== value) clean[key] = value;
  }
  return clean;
}

/**
 * Option choices as they are saved: known options with one of their values,
 * and only where the value differs from the template's. Never throws.
 */
export function prunePrintOptions(options: unknown, context: { settings: TemplateSettings }): PrintOptionChoices {
  if (context.settings.templateType !== "layout") return {};
  const given = wellFormedOptions(options) as Record<string, unknown>;
  const clean: Record<string, unknown> = {};
  for (const option of PRINT_OPTIONS) {
    if (given[option.key] !== undefined && given[option.key] !== printOptionValue(context.settings, option)) clean[option.key] = given[option.key];
  }
  return clean as PrintOptionChoices;
}

/** Spacing choices as they are saved (layout/spacing.ts pruneGaps); none on custom HTML. Never throws. */
export function pruneGapChoices(gaps: unknown, context: { settings: TemplateSettings }): GapChoices {
  return context.settings.templateType === "layout" ? pruneGaps(gaps, context) : {};
}

/** The JSON stored for a document's choices; null when there are none (prints as the template). */
export function serializeFieldOverrides(fields: FieldChoices, base: FieldOverridesBase, options: PrintOptionChoices = {}, gaps: GapChoices = {}): string | null {
  if (!some(fields) && !some(options) && !some(gaps)) return null;
  const overrides: FieldOverrides = { v: 1, fields, ...(some(options) ? { options } : {}), ...(some(gaps) ? { gaps } : {}), base };
  return JSON.stringify(overrides);
}

/**
 * The settings one document prints with, after its own field choices
 * (print-fields.ts applyFieldChoices; unknown keys are ignored). Custom HTML
 * templates have no fields and print as they are.
 */
export function applyOverrides(settings: TemplateSettings, overrides: FieldOverrides | null): TemplateSettings {
  if (!overrides || settings.templateType === "custom-html") return settings;
  return applyGaps(applyPrintOptions(applyFieldChoices(settings, overrides.fields), overrides.options), overrides.gaps);
}

/**
 * Activity log wording for a change of choices: one phrase per field, option
 * or space whose value changed, by its name, e.g. "Discount column hidden;
 * Customer TRN shown; Page numbers as template; Row height: 9; Space above
 * Totals: 60 pt; Space above Notes as template" (a field key the registry
 * does not know reads as itself; a space whose part is no longer on the
 * template is left out). Empty when nothing changed.
 */
export function describeFieldChoiceChanges(
  before: FieldChoices,
  after: FieldChoices,
  documentType?: string,
  options: { before?: PrintOptionChoices; after?: PrintOptionChoices } = {},
  gaps: { before?: GapChoices; after?: GapChoices; labels?: Record<string, string> } = {},
): string {
  const name = (key: string) => {
    const field = printFieldByKey(key);
    return field ? fieldLabel(field, documentType) : key;
  };
  const phrases: string[] = [];
  for (const [key, value] of Object.entries(after)) {
    if (before[key] !== value) phrases.push(`${name(key)} ${value ? "shown" : "hidden"}`);
  }
  for (const key of Object.keys(before)) {
    if (!Object.hasOwn(after, key)) phrases.push(`${name(key)} as template`);
  }
  const was = options.before ?? {};
  const now = options.after ?? {};
  for (const option of PRINT_OPTIONS) {
    const value = now[option.key];
    if (value !== undefined && value !== was[option.key]) phrases.push(`${option.label}: ${printOptionValueLabel(option, value)}`);
    else if (value === undefined && was[option.key] !== undefined) phrases.push(`${option.label} as template`);
  }
  const gapsWas = gaps.before ?? {};
  const gapsNow = gaps.after ?? {};
  const labels = gaps.labels ?? {};
  for (const key of new Set([...Object.keys(gapsNow), ...Object.keys(gapsWas)])) {
    if (!Object.hasOwn(labels, key)) continue;
    if (Object.hasOwn(gapsNow, key) && gapsNow[key] !== gapsWas[key]) phrases.push(`${labels[key]}: ${gapsNow[key]} pt`);
    else if (!Object.hasOwn(gapsNow, key) && Object.hasOwn(gapsWas, key)) phrases.push(`${labels[key]} as template`);
  }
  return phrases.join("; ");
}

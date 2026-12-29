import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getBusinessDb } from "@/core/db/business";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { sanitizeRichDoc, type RichDoc } from "./rich-text";
import { richDocSchema } from "./sections";
import { TERMS_DOCUMENTS, type TermsDocument } from "./terms-options";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { whatChanged } from "@/modules/activity-log/what-changed";
import { richDocToPlainText } from "./rich-text";

/** A terms & conditions section kept in Settings and offered on documents. */
export type TermsSectionSetting = {
  id: string;
  name: string;
  defaultBody: RichDoc | null;
  defaultOn: TermsDocument[];
  position: number;
  isActive: boolean;
};

type Row = { id: string; name: string; default_body: string | null; default_on: number; position: number; is_active: number };

/** One number holds the ticks: 1 is all of them (the one tick from before "quotes, orders, invoices"), else a bit for each. */
const BITS: Record<TermsDocument, number> = { quotes: 2, orders: 4, invoices: 8 };
const readTicks = (value: number): TermsDocument[] => TERMS_DOCUMENTS.map((document) => document.value).filter((document) => value === 1 || (value & BITS[document]) !== 0);
const writeTicks = (ticks: readonly TermsDocument[]) => (TERMS_DOCUMENTS.every(({ value }) => ticks.includes(value)) ? 1 : [...new Set(ticks)].reduce((sum, document) => sum + BITS[document], 0));
const ticksInWords = (ticks: readonly TermsDocument[]) => TERMS_DOCUMENTS.filter(({ value }) => ticks.includes(value)).map(({ short }) => short.toLowerCase()).join(", ") || "no documents";

const toSetting = (row: Row): TermsSectionSetting => ({
  id: row.id,
  name: row.name,
  defaultBody: sanitizeRichDoc(row.default_body),
  defaultOn: readTicks(row.default_on),
  position: row.position,
  isActive: row.is_active === 1,
});

export const termsSectionSettingInputSchema = z.object({
  name: z.string().trim().min(1, "Enter a name").max(200),
  defaultBody: richDocSchema,
  defaultOn: z.array(z.enum(["quotes", "orders", "invoices"])).max(3).default([]),
});
export type TermsSectionSettingInput = z.input<typeof termsSectionSettingInputSchema>;

export function listTermsSectionSettings(businessId: string, userId: string, options?: { activeOnly?: boolean }): TermsSectionSetting[] {
  const { sqlite } = getBusinessDb(businessId, userId);
  const rows = sqlite
    .prepare(`SELECT id, name, default_body, default_on, position, is_active FROM document_terms_sections ${options?.activeOnly ? "WHERE is_active = 1" : ""} ORDER BY position, name`)
    .all() as Row[];
  return rows.map(toSetting);
}

function assertUniqueName(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], name: string, exceptId?: string) {
  const clash = sqlite.prepare("SELECT id FROM document_terms_sections WHERE LOWER(name) = LOWER(?) AND id <> ?").get(name, exceptId ?? "");
  if (clash) throw new Error(`A section called "${name}" already exists.`);
}

function readSection(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], id: string) {
  const row = sqlite.prepare("SELECT id, name, default_body, default_on, position, is_active FROM document_terms_sections WHERE id = ?").get(id) as Row | undefined;
  return row ? toSetting(row) : null;
}

function logTerms(businessId: string, userId: string, sqlite: ReturnType<typeof getBusinessDb>["sqlite"], action: "created" | "updated" | "deleted", id: string, summary: string) {
  recordActivity(businessId, { userId, action, entityType: "settings", entityId: id, summary, details: { area: "terms-and-conditions" }, sqlite });
}

export function createTermsSectionSetting(businessId: string, userId: string, input: TermsSectionSettingInput): string {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const data = termsSectionSettingInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  assertUniqueName(sqlite, data.name);
  const id = randomUUID();
  const now = new Date().toISOString();
  const position = (sqlite.prepare("SELECT COALESCE(MAX(position), 0) + 1 AS next FROM document_terms_sections").get() as { next: number }).next;
  sqlite
    .prepare("INSERT INTO document_terms_sections (id, name, default_body, default_on, position, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)")
    .run(id, data.name, data.defaultBody ? JSON.stringify(data.defaultBody) : null, writeTicks(data.defaultOn), position, now, now);
  logTerms(businessId, userId, sqlite, "created", id, `Added terms & conditions "${data.name}", on new ${ticksInWords(data.defaultOn)}`);
  return id;
}

export function updateTermsSectionSetting(businessId: string, userId: string, id: string, input: TermsSectionSettingInput) {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const data = termsSectionSettingInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const before = readSection(sqlite, id);
  if (!before) throw new Error("Section not found.");
  assertUniqueName(sqlite, data.name, id);
  sqlite
    .prepare("UPDATE document_terms_sections SET name = ?, default_body = ?, default_on = ?, updated_at = ? WHERE id = ?")
    .run(data.name, data.defaultBody ? JSON.stringify(data.defaultBody) : null, writeTicks(data.defaultOn), new Date().toISOString(), id);
  logTerms(businessId, userId, sqlite, "updated", id, `Updated terms & conditions "${data.name}": ${whatChanged([
    { label: "Name", from: before.name, to: data.name },
    { label: "On new", from: ticksInWords(before.defaultOn), to: ticksInWords(data.defaultOn) },
    { label: "Text", from: richDocToPlainText(before.defaultBody), to: richDocToPlainText(sanitizeRichDoc(data.defaultBody)) },
  ]) || "nothing changed"}`);
}

export function setTermsSectionSettingActive(businessId: string, userId: string, id: string, isActive: boolean) {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.prepare("UPDATE document_terms_sections SET is_active = ?, updated_at = ? WHERE id = ?").run(isActive ? 1 : 0, new Date().toISOString(), id);
  const section = readSection(sqlite, id);
  if (section) logTerms(businessId, userId, sqlite, "updated", id, `${isActive ? "Activated" : "Deactivated"} terms & conditions "${section.name}"`);
}

/** Moves a section one place up or down in the order quotes list them. */
export function moveTermsSectionSetting(businessId: string, userId: string, id: string, direction: "up" | "down") {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const ids = (sqlite.prepare("SELECT id FROM document_terms_sections ORDER BY position, name").all() as { id: string }[]).map((row) => row.id);
  const index = ids.indexOf(id);
  const target = direction === "up" ? index - 1 : index + 1;
  if (index < 0 || target < 0 || target >= ids.length) return;
  [ids[index], ids[target]] = [ids[target], ids[index]];
  const update = sqlite.prepare("UPDATE document_terms_sections SET position = ? WHERE id = ?");
  sqlite.transaction(() => ids.forEach((rowId, position) => update.run(position + 1, rowId)))();
  logTerms(businessId, userId, sqlite, "updated", id, `Moved terms & conditions "${readSection(sqlite, id)?.name}": place ${index + 1} → ${target + 1}`);
}

/** Sections are only deleted when unused names matter; documents keep their own copy of the text. */
export function deleteTermsSectionSetting(businessId: string, userId: string, id: string) {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const section = readSection(sqlite, id);
  if (!section) return;
  sqlite.prepare("DELETE FROM document_terms_sections WHERE id = ?").run(id);
  logTerms(businessId, userId, sqlite, "deleted", id, `Deleted terms & conditions "${section.name}"`);
}

/** The active sections a document form offers as tick-chips, in Settings order. */
export function getTermsSectionOptions(businessId: string, userId: string) {
  return listTermsSectionSettings(businessId, userId, { activeOnly: true }).map(({ id, name, defaultBody, defaultOn }) => ({ id, name, defaultBody, defaultOn }));
}

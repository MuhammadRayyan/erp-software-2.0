import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getBusinessDb } from "@/core/db/business";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { sanitizeRichDoc, type RichDoc } from "./rich-text";
import { richDocSchema } from "./sections";

/** A terms & conditions section kept in Settings and offered on documents. */
export type TermsSectionSetting = {
  id: string;
  name: string;
  defaultBody: RichDoc | null;
  defaultOn: boolean;
  position: number;
  isActive: boolean;
};

type Row = { id: string; name: string; default_body: string | null; default_on: number; position: number; is_active: number };

const toSetting = (row: Row): TermsSectionSetting => ({
  id: row.id,
  name: row.name,
  defaultBody: sanitizeRichDoc(row.default_body),
  defaultOn: row.default_on === 1,
  position: row.position,
  isActive: row.is_active === 1,
});

export const termsSectionSettingInputSchema = z.object({
  name: z.string().trim().min(1, "Enter a name").max(200),
  defaultBody: richDocSchema,
  defaultOn: z.boolean().default(false),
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
    .run(id, data.name, data.defaultBody ? JSON.stringify(data.defaultBody) : null, data.defaultOn ? 1 : 0, position, now, now);
  return id;
}

export function updateTermsSectionSetting(businessId: string, userId: string, id: string, input: TermsSectionSettingInput) {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const data = termsSectionSettingInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  assertUniqueName(sqlite, data.name, id);
  const result = sqlite
    .prepare("UPDATE document_terms_sections SET name = ?, default_body = ?, default_on = ?, updated_at = ? WHERE id = ?")
    .run(data.name, data.defaultBody ? JSON.stringify(data.defaultBody) : null, data.defaultOn ? 1 : 0, new Date().toISOString(), id);
  if (result.changes === 0) throw new Error("Section not found.");
}

export function setTermsSectionSettingActive(businessId: string, userId: string, id: string, isActive: boolean) {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.prepare("UPDATE document_terms_sections SET is_active = ?, updated_at = ? WHERE id = ?").run(isActive ? 1 : 0, new Date().toISOString(), id);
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
}

/** Sections are only deleted when unused names matter; documents keep their own copy of the text. */
export function deleteTermsSectionSetting(businessId: string, userId: string, id: string) {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.prepare("DELETE FROM document_terms_sections WHERE id = ?").run(id);
}

/** The active sections a document form offers as tick-chips, in Settings order. */
export function getTermsSectionOptions(businessId: string, userId: string) {
  return listTermsSectionSettings(businessId, userId, { activeOnly: true }).map(({ id, name, defaultBody, defaultOn }) => ({ id, name, defaultBody, defaultOn }));
}

import "server-only";

import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { HEADER_CUSTOM_FIELD_ENTITY } from "@/modules/documents/document-extras-input";
import type { CustomFieldEntityType } from "./custom-field-input";
import { customFieldValuesForEntitiesInDb, listCustomFieldDefinitions } from "./custom-field-service";

/**
 * Custom fields belong to one kind of document. On the way to the next one
 * (quote → order → invoice …) a value goes into the field of the same name and
 * type, on the document and on its lines; a choice the other list doesn't
 * offer stays behind. The values keep the ids of the fields they come from
 * until here, so a line made from several documents may hold all of theirs:
 * the last one that says something counts.
 */
type Values = Record<string, string>;
type DocumentType = keyof typeof HEADER_CUSTOM_FIELD_ENTITY;
export type CarriedFrom = { documentType: DocumentType; documentId: string | null | undefined };

const sameName = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

/** Turns values of any kind of document into those of `target`. */
function carrier(businessId: string, userId: string, target: CustomFieldEntityType): (values: Values | undefined) => Values {
  const all = listCustomFieldDefinitions(businessId, userId);
  const own = all.filter((definition) => definition.entityType === target);
  if (!own.length) return () => ({});
  const byId = new Map(all.map((definition) => [definition.id, definition]));
  return (values) => {
    const carried: Values = {};
    for (const [id, value] of Object.entries(values ?? {})) {
      const from = byId.get(id);
      if (!from || !value.trim()) continue;
      const to = own.find((definition) => definition.id === id) ?? own.find((definition) => definition.fieldType === from.fieldType && sameName(definition.name) === sameName(from.name));
      if (to && (to.fieldType !== "select" || to.selectOptions.includes(value))) carried[to.id] = value;
    }
    return carried;
  };
}

/** The lines of a document about to be made, with their custom fields in its own terms. */
export function carryLineFields<Line extends object>(businessId: string, userId: string, target: CustomFieldEntityType, lines: readonly Line[]): Line[] {
  const valuesOf = (line: Line) => (line as { customFields?: Values }).customFields;
  if (!lines.some((line) => Object.keys(valuesOf(line) ?? {}).length)) return [...lines];
  const carry = carrier(businessId, userId, target);
  return lines.map((line) => (valuesOf(line) ? { ...line, customFields: carry(valuesOf(line)) } : line));
}

/** What a new document's own fields start with, from the documents it is made from (the last that says something counts). */
export function carriedHeaderFields(businessId: string, userId: string, target: DocumentType, sources: readonly CarriedFrom[]): Values {
  const { sqlite } = getBusinessDb(businessId, userId);
  const values: Values = {};
  for (const { documentType, documentId } of sources) {
    if (documentId) Object.assign(values, onlyFilled(customFieldValuesForEntitiesInDb(sqlite, HEADER_CUSTOM_FIELD_ENTITY[documentType], [documentId]).get(documentId)));
  }
  return Object.keys(values).length ? carrier(businessId, userId, HEADER_CUSTOM_FIELD_ENTITY[target])(values) : {};
}

const onlyFilled = (values: Values | undefined): Values => Object.fromEntries(Object.entries(values ?? {}).filter(([, value]) => value.trim()));

/** The same for a draft that was made without a form: written as they are, a required field nobody filled in stays for the draft's form. */
export function carryHeaderFields(businessId: string, userId: string, target: { documentType: DocumentType; documentId: string }, sources: readonly CarriedFrom[]) {
  const values = Object.entries(carriedHeaderFields(businessId, userId, target.documentType, sources));
  if (!values.length) return;
  const { sqlite } = getBusinessDb(businessId, userId);
  const write = sqlite.prepare(`INSERT INTO custom_field_values (id, definition_id, entity_id, value, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(definition_id, entity_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
  const now = new Date().toISOString();
  sqlite.transaction(() => values.forEach(([id, value]) => write.run(randomUUID(), id, target.documentId, value, now))).immediate();
}

/** Lines read straight from their table, with what their custom fields say. */
export function lineFieldsOf(sqlite: Database.Database, source: CustomFieldEntityType, lineIds: readonly string[]): Map<string, Values> {
  return customFieldValuesForEntitiesInDb(sqlite, source, [...lineIds]);
}

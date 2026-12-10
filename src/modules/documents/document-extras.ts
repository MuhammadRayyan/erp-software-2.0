import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { copyCustomFieldValuesInTransaction, saveCustomFieldValuesInTransaction } from "@/modules/custom-fields/custom-field-service";
import type { CustomFieldEntityType } from "@/modules/custom-fields/custom-field-input";
import { recordDocumentTemplateInTransaction } from "@/modules/document-templates/template-service";
import { HEADER_CUSTOM_FIELD_ENTITY, type DocumentExtras } from "./document-extras-input";

/**
 * Inside the caller's transaction: records the PDF template of a document
 * that has none yet (copied from `sources`, the documents it was made from,
 * else its type's default) and saves its header custom fields when given.
 */
export function saveDocumentExtrasInTransaction(
  sqlite: Database.Database,
  target: {
    documentType: string;
    documentId: string;
    customFieldEntity?: CustomFieldEntityType;
    sources?: { documentType: string; documentId: string | null | undefined }[];
  },
  extras: DocumentExtras,
) {
  recordDocumentTemplateInTransaction(sqlite, target.documentType, target.documentId, target.sources);
  if (target.customFieldEntity && extras.customFields) {
    saveCustomFieldValuesInTransaction(sqlite, target.customFieldEntity, target.documentId, extras.customFields);
  }
}

/** Copies a document's header custom field values to its duplicate. */
export function copyHeaderCustomFields(
  businessId: string,
  userId: string,
  documentType: keyof typeof HEADER_CUSTOM_FIELD_ENTITY,
  fromId: string,
  toId: string,
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    copyCustomFieldValuesInTransaction(sqlite, HEADER_CUSTOM_FIELD_ENTITY[documentType], fromId, toId);
  }).immediate();
}

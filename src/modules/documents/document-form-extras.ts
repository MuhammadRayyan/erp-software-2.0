import "server-only";
import { getCustomFieldValuesForEntities, listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { carriedHeaderFields, type CarriedFrom } from "@/modules/custom-fields/carry-custom-fields";
import { HEADER_CUSTOM_FIELD_ENTITY, type DocumentFormExtras } from "./document-extras-input";

/** Header custom fields for a document form, with the saved values of the document being edited, or (new) what comes along from the documents it is made from. */
export function getDocumentFormExtras(businessId: string, userId: string, documentType: string, documentId?: string | null, madeFrom: readonly CarriedFrom[] = []): DocumentFormExtras {
  const entity = HEADER_CUSTOM_FIELD_ENTITY[documentType as keyof typeof HEADER_CUSTOM_FIELD_ENTITY];
  const customFields = entity
    ? listCustomFieldDefinitions(businessId, userId, entity).map(({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired }))
    : [];
  const customFieldValues =
    entity && documentId && customFields.length
      ? getCustomFieldValuesForEntities(businessId, userId, entity, [documentId]).get(documentId) ?? {}
      : customFields.length && madeFrom.some((source) => source.documentId)
        ? carriedHeaderFields(businessId, userId, documentType as keyof typeof HEADER_CUSTOM_FIELD_ENTITY, madeFrom)
        : {};
  return { customFields, customFieldValues };
}

/** Line custom field definitions for a form, and the saved values of existing lines (keyed by line id). */
export function getLineCustomFieldsForForm(
  businessId: string,
  userId: string,
  entity: "sales_credit_note_line" | "debit_note_line" | "delivery_note_line" | "goods_receipt_line",
  lineIds: string[] = [],
) {
  const definitions = listCustomFieldDefinitions(businessId, userId, entity).map(({ id, name, fieldType, selectOptions, isRequired }) => ({
    id,
    name,
    fieldType,
    selectOptions,
    isRequired,
  }));
  const values = definitions.length && lineIds.length ? getCustomFieldValuesForEntities(businessId, userId, entity, lineIds) : new Map<string, Record<string, string>>();
  return { definitions, valuesFor: (lineId: string) => values.get(lineId) ?? {} };
}

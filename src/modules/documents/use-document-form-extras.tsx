"use client";

import { useMemo, useState } from "react";
import { CustomFieldInputs } from "@/modules/custom-fields/custom-field-inputs";
import {
  buildInitialCustomFieldValues,
  firstMissingRequiredCustomField,
  haveCustomFieldValuesChanged,
} from "@/modules/custom-fields/custom-field-display";
import type { TypedBeside } from "@/hooks/use-save-form";
import type { DocumentExtras, DocumentFormExtras } from "./document-extras-input";

const NONE: DocumentFormExtras = { customFields: [], customFieldValues: {} };

/**
 * State for a document form's header custom fields. Forms place
 * `headerFields` inside their header grid (each control is one grid cell),
 * add `payload()` to the values they save, and check `missingRequired()`
 * before saving.
 */
export function useDocumentFormExtras(extras: DocumentFormExtras = NONE) {
  const initialValues = useMemo(
    () => buildInitialCustomFieldValues(extras.customFields, extras.customFieldValues),
    [extras.customFields, extras.customFieldValues],
  );
  const [customValues, setCustomValues] = useState<Record<string, string>>(initialValues);
  const showFields = extras.customFields.length > 0;

  const headerFields = showFields ? (
    <CustomFieldInputs
      definitions={extras.customFields}
      values={customValues}
      onChange={(definitionId, value) => setCustomValues((current) => ({ ...current, [definitionId]: value }))}
      className="contents"
    />
  ) : null;

  return {
    headerFields,
    /** For `useSaveForm`: they are kept and put back with the rest of the form. */
    beside: {
      dirty: haveCustomFieldValuesChanged(initialValues, customValues),
      values: customValues,
      restore: (values) => setCustomValues(values as Record<string, string>),
    } satisfies TypedBeside,
    /** What a document chosen in the form brings along; what was typed stays. */
    bring: (values: Record<string, string>) => setCustomValues((current) => ({ ...values, ...Object.fromEntries(Object.entries(current).filter(([, value]) => value && value !== "false")) })),
    /** Name of the first required custom field left empty, or null. */
    missingRequired: () => firstMissingRequiredCustomField(extras.customFields, customValues),
    payload: (): DocumentExtras => (showFields ? { customFields: customValues } : {}),
  };
}

"use client";

import { useWatch, type Control, type FieldPath, type FieldPathValue, type FieldValues, type UseFormSetValue } from "react-hook-form";
import { FormField } from "@/components/ui/form-field";
import { Select } from "@/components/ui/select";
import { defaultTermLabel, type PaymentTermRules } from "../terms";

/** An imported number of days that is no term of the list. */
const TYPED_DAYS = "days";

/** The term agreed with a customer or supplier, chosen from Settings; the business's default comes first. */
export function PaymentTermField<T extends FieldValues>({ control, setValue, rules, initialDays = 0 }: { control: Control<T>; setValue: UseFormSetValue<T>; rules: PaymentTermRules; initialDays?: number }) {
  const termId: string | undefined = useWatch({ control, name: "paymentTermsId" as FieldPath<T> });
  const days: number | undefined = useWatch({ control, name: "paymentTermsDays" as FieldPath<T> });
  const set = (name: string, value: string | number) => setValue(name as FieldPath<T>, value as FieldPathValue<T, FieldPath<T>>, { shouldDirty: true });
  const chosen = termId && rules.terms.some((term) => term.id === termId);
  return (
    <FormField label="Payment terms" htmlFor="paymentTermsId">
      <Select
        id="paymentTermsId"
        ariaLabel="Payment terms"
        value={chosen ? termId : Number(days) > 0 ? TYPED_DAYS : ""}
        onValueChange={(next) => {
          set("paymentTermsId", next === TYPED_DAYS ? "" : next);
          set("paymentTermsDays", next === TYPED_DAYS ? initialDays : 0);
        }}
        options={[
          { value: "", label: defaultTermLabel(rules) },
          ...(initialDays > 0 ? [{ value: TYPED_DAYS, label: `${initialDays} days` }] : []),
          ...rules.terms.map((term) => ({ value: term.id!, label: term.name })),
        ]}
      />
    </FormField>
  );
}

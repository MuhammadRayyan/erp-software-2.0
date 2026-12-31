"use client";

import type { Control, FieldPath, FieldPathValue, FieldValues, UseFormSetValue } from "react-hook-form";
import { useWatch } from "react-hook-form";
import { FormField } from "@/components/ui/form-field";
import { Select } from "@/components/ui/select";

export type PartyCurrencies = { base: string; options: { value: string; label: string }[] };

/** The currency a customer's or supplier's documents start in. Not shown while the business has only one. */
export function PartyCurrencyField<T extends FieldValues>({ control, setValue, currencies }: { control: Control<T>; setValue: UseFormSetValue<T>; currencies?: PartyCurrencies }) {
  const name = "defaultCurrencyCode" as FieldPath<T>;
  const value: string | undefined = useWatch({ control, name });
  if (!currencies || currencies.options.length < 2) return null;
  return (
    <FormField label="Currency" htmlFor="defaultCurrencyCode">
      <Select id="defaultCurrencyCode" ariaLabel="Currency" searchable value={value || currencies.base} options={currencies.options}
        onValueChange={(next) => setValue(name, next as FieldPathValue<T, FieldPath<T>>, { shouldDirty: true })} />
    </FormField>
  );
}

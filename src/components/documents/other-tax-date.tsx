"use client";

import { useWatch, type Control, type UseFormRegister, type UseFormSetValue } from "react-hook-form";
import { FieldError } from "@/components/ui/field-error";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { FormRevealField } from "@/components/ui/reveal-field";
import { fieldErrorProps } from "@/lib/form-errors";

/** Whether a line has a tax: only then do the tax date (and the emirate) matter. */
export const hasTaxedLine = (lines: readonly ({ taxCodeId?: string } | undefined)[] | undefined, taxCodes: readonly { id: string; vatCategory?: string | null }[]) =>
  (lines ?? []).some((line) => { const code = taxCodes.find((tax) => tax.id === line?.taxCodeId); return Boolean(code && code.vatCategory !== "out_of_scope"); });

/**
 * The date the VAT is reported on, when it isn't the document's own. Empty, it
 * follows the document's date. On its own, so that typing on a line doesn't
 * redraw the form.
 */
export function OtherTaxDate({ control, register, setValue, taxCodes, error }: {
  control: Control<any>; register: UseFormRegister<any>; setValue: UseFormSetValue<any>; taxCodes: readonly { id: string; vatCategory?: string | null }[]; error?: { message?: string };
}) {
  if (!hasTaxedLine(useWatch({ control, name: "lines" }), taxCodes)) return null;
  return (
    <FormRevealField className="col-span-full" control={control} setValue={setValue} names={["taxDate"]} label="Other tax date" contentClassName={FIELD_WIDTH.sm}>
      <Input id="taxDate" aria-label="Tax date" type="date" {...register("taxDate")} {...fieldErrorProps("taxDate", error)} />
      <FieldError name="taxDate" message={error?.message} />
    </FormRevealField>
  );
}

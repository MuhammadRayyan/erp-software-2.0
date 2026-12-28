"use client";
import { FormError } from "@/components/form-error";

import Link from "@/components/ui/link";
import { useMemo, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller } from "react-hook-form";
import { useSaveForm } from "@/hooks/use-save-form";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { FormRevealField } from "@/components/ui/reveal-field";
import { Textarea } from "@/components/ui/textarea";
import { CustomFieldInputs, type CustomFieldInputDefinition } from "@/modules/custom-fields/custom-field-inputs";
import { buildInitialCustomFieldValues, firstMissingRequiredCustomField, haveCustomFieldValuesChanged } from "@/modules/custom-fields/custom-field-display";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { createSupplierAction, updateSupplierAction } from "./actions";
import { PartyAddressFields, PartyEInvoicingFields, PartyTaxFields, hasEInvoicingError } from "@/modules/shared/party-identity-fields";
import { supplierInputSchema, type SupplierInput } from "./supplier-input";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps, applyServerFieldErrors, focusFirstInvalidField, refuseSave } from "@/lib/form-errors";

export function SupplierForm({ businessId, supplierId, initial, customFields = [], customFieldValues, onCreated, onCancel }: {
  businessId: string;
  supplierId?: string;
  initial: SupplierInput;
  customFields?: CustomFieldInputDefinition[];
  customFieldValues?: Record<string, string>;
  /** In a dialog: called with the new supplier instead of opening its page. */
  onCreated?: (supplierId: string, values: SupplierInput) => void;
  onCancel?: () => void;
}) {
  const [serverError, setServerError] = useState("");
  const initialCustomValues = useMemo(
    () => buildInitialCustomFieldValues(customFields, customFieldValues),
    [customFields, customFieldValues],
  );
  const [customValues, setCustomValues] = useState<Record<string, string>>(initialCustomValues);
  const form = useSaveForm<SupplierInput>({
    resolver: zodResolver(supplierInputSchema),
    // Validate on submit, then live as the user corrects fields. Blur validation
    // inserted error text that shifted the Save button mid-click.
    mode: "onSubmit",
    reValidateMode: "onChange",
    defaultValues: initial,
  });
  const { register, control, handleSubmit, setError, formState: { errors, isSubmitting, isDirty, isSubmitSuccessful } } = form;
  const customDirty = haveCustomFieldValuesChanged(initialCustomValues, customValues);
  useUnsavedChanges((isDirty || customDirty) && !isSubmitSuccessful && !onCreated);
  // The e-invoicing section is collapsible; it opens itself when one of its
  // fields fails validation so the error is never hidden behind the fold.
  const [eInvoicingOpen, setEInvoicingOpen] = useState(false);
  async function submit(values: SupplierInput) {
    setServerError("");
    const missingCustomField = firstMissingRequiredCustomField(customFields, customValues);
    if (missingCustomField) return refuseSave(setError, setServerError, `"${missingCustomField}" is required.`);
    const result = supplierId
      ? await updateSupplierAction(businessId, supplierId, values, customValues)
      : await createSupplierAction(businessId, values, customValues, { stay: Boolean(onCreated) });
    if (result.fieldErrors) {
      if (hasEInvoicingError(Object.keys(result.fieldErrors))) setEInvoicingOpen(true);
      applyServerFieldErrors(setError, result.fieldErrors);
    }
    if (result.error) setServerError(result.error);
    if (!result.error && !result.fieldErrors && result.supplierId && onCreated) {
      onCreated(result.supplierId, values);
      return true;
    }
  }
  const cancelHref = supplierId ? `/b/${businessId}/suppliers/${supplierId}` : `/b/${businessId}/suppliers`;
  return (
    <form
      onSubmit={handleSubmit(submit, (invalid, event) => {
        if (hasEInvoicingError(Object.keys(invalid))) setEInvoicingOpen(true);
        focusFirstInvalidField(invalid, event);
      })}
      className="space-y-7 max-w-4xl"
      noValidate
    >
      {serverError && <FormError message={serverError} />}

      <section className="border-b border-border pb-7">
        <h2 className="text-base font-semibold">Primary details</h2>
        <div className="mt-5 grid gap-5 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="name" required>Supplier name</Label>
            <Input id="name" autoFocus {...register("name")} {...fieldErrorProps("name", errors.name)} />
            <FieldError name="name" message={errors.name?.message} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="email">Email</Label>
            <Input id="email" type="email" {...register("email")} {...fieldErrorProps("email", errors.email)} />
            <FieldError name="email" message={errors.email?.message} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="phone">Phone</Label>
            <Input id="phone" type="tel" {...register("phone")} {...fieldErrorProps("phone", errors.phone)} />
            <FieldError name="phone" message={errors.phone?.message} />
          </div>
          <PartyTaxFields form={form} />
        </div>
      </section>

      <section className="border-b border-border pb-7">
        <h2 className="text-base font-semibold">Address</h2>
        <div className="mt-5"><PartyAddressFields form={form} /></div>
      </section>

      <section className="border-b border-border pb-7">
        <h2 className="text-base font-semibold">Additional options</h2>
        <div className="mt-5 grid gap-5 sm:grid-cols-2">
          <FormRevealField control={form.control} setValue={form.setValue} names={["paymentTermsDays"]} emptyValues={{ paymentTermsDays: 0 }} label="Payment terms" className="sm:col-span-2">
            <div className="flex items-center gap-2">
              <Input id="paymentTermsDays" aria-label="Payment terms in days" type="number" min={0} max={365} className={FIELD_WIDTH.xs} {...register("paymentTermsDays")} {...fieldErrorProps("paymentTermsDays", errors.paymentTermsDays)} />
              <span className="text-sm text-muted-foreground">days</span>
            </div>
            <FieldError name="paymentTermsDays" message={errors.paymentTermsDays?.message} />
          </FormRevealField>
          <FormRevealField control={form.control} setValue={form.setValue} names={["notes"]} label="Notes" className="sm:col-span-2" contentClassName={FIELD_WIDTH.lg}>
            <Textarea id="notes" aria-label="Notes" rows={4} {...register("notes")} {...fieldErrorProps("notes", errors.notes)} />
            <FieldError name="notes" message={errors.notes?.message} />
          </FormRevealField>
          <div className="space-y-1.5 sm:col-span-2 pt-2">
            <Controller control={control} name="isActive" render={({ field }) => <CheckboxField checked={Boolean(field.value)} onCheckedChange={(c) => field.onChange(Boolean(c))} label="Active supplier" />} />
          </div>
        </div>
      </section>

      <details
        open={eInvoicingOpen}
        onToggle={(event) => setEInvoicingOpen(event.currentTarget.open)}
        className="group border-b border-border pb-7"
      >
        <summary className="cursor-pointer text-base font-semibold text-foreground select-none">
          E-invoicing
        </summary>
        <div className="mt-5"><PartyEInvoicingFields form={form} party="supplier" /></div>
      </details>

      {customFields.length > 0 && (
        <section className="border-b border-border pb-7">
          <h2 className="text-base font-semibold">Custom fields</h2>
          <CustomFieldInputs
            definitions={customFields}
            values={customValues}
            onChange={(definitionId, value) => setCustomValues((current) => ({ ...current, [definitionId]: value }))}
            className="mt-5 grid gap-5 sm:grid-cols-2"
            checkboxClassName="size-4 rounded-[4px] border-border-strong accent-primary"
          />
        </section>
      )}

      <div className="flex justify-end gap-2">
        {onCancel
          ? <Button press type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
          : <Button press asChild variant="ghost"><Link href={cancelHref}>Cancel</Link></Button>}
        <Button permission={"save"} type="submit" loading={isSubmitting}>
          {supplierId ? "Save changes" : "Save supplier"}
        </Button>
      </div>
    </form>
  );
}

"use client";

import { useState } from "react";
import { Controller, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { FormError } from "@/components/form-error";
import { DocumentFormFooter } from "@/components/document-form-footer";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field-error";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { FormSelect } from "@/components/ui/select";
import { useSaveForm } from "@/hooks/use-save-form";
import { useOpenSaved } from "@/hooks/use-way-back";
import { cn } from "@/lib/cn";
import { saveAnswer } from "@/lib/action-result";
import { applyServerFieldErrors, fieldErrorId, fieldErrorProps, focusFirstInvalidField } from "@/lib/form-errors";
import { CHANGES_SAVED } from "@/lib/saved-notice";
import { emirateLabels, emirates } from "@/modules/tax/uae-vat-config";
import { saveBusinessBasicsAction } from "./actions";
import { businessBasicsSchema, type BusinessBasicsInput } from "./business-basics-input";

const EMIRATES = [{ value: "", label: "" }, ...emirates.map((emirate) => ({ value: emirate, label: emirateLabels[emirate] }))];
const REGISTERED = [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }] as const;
const IN_PRICES = [{ value: "yes", label: "Yes, included" }, { value: "no", label: "No, on top" }] as const;

/** "Get started", first step: what every invoice needs of the business. */
export function BusinessBasicsForm({ businessId, initial }: { businessId: string; initial: BusinessBasicsInput }) {
  const openSaved = useOpenSaved();
  const [serverError, setServerError] = useState("");
  const { register, control, handleSubmit, setError, unfinished, formState: { errors, isSubmitting } } = useSaveForm<BusinessBasicsInput>({
    resolver: zodResolver(businessBasicsSchema),
    mode: "onSubmit",
    reValidateMode: "onChange",
    defaultValues: initial,
  });
  const registered = useWatch({ control, name: "vatRegistered" }) === "yes";

  async function save(values: BusinessBasicsInput) {
    setServerError("");
    const result = await saveAnswer(saveBusinessBasicsAction(businessId, values));
    if (result.fieldErrors) applyServerFieldErrors(setError, result.fieldErrors);
    if (result.error) return setServerError(result.error);
    openSaved({ path: `/b/${businessId}/overview`, notice: CHANGES_SAVED });
  }

  const text = (name: "legalName" | "addressLine1" | "city" | "trn", label: string, required = false, props: React.ComponentProps<typeof Input> = {}) => (
    <div className={cn("space-y-1.5", FIELD_WIDTH.md)}>
      <Label htmlFor={name} required={required}>{label}</Label>
      <Input id={name} {...props} {...register(name)} {...fieldErrorProps(name, errors[name])} />
      <FieldError name={name} message={errors[name]?.message} />
    </div>
  );
  const question = (name: "vatRegistered" | "pricesIncludeVat", label: string, options: readonly { value: "yes" | "no"; label: string }[]) => (
    <div className="space-y-1.5">
      <p className="text-[13px] font-medium text-foreground">{label}</p>
      <Controller control={control} name={name} render={({ field }) => <SegmentedControl ariaLabel={label} size="md" value={field.value || null} onValueChange={field.onChange} options={options} />} />
      <FieldError name={name} message={errors[name]?.message} />
    </div>
  );

  return (
    <form onSubmit={handleSubmit(save, focusFirstInvalidField)} className="max-w-4xl space-y-5" noValidate>
      <UnfinishedBanner unfinished={unfinished} />
      {serverError && <FormError message={serverError} />}
      {text("legalName", "Name on the trade licence", true)}
      {text("addressLine1", "Address", true)}
      {text("city", "City")}
      <div className={cn("space-y-1.5", FIELD_WIDTH.md)}>
        <Label htmlFor="emirate" required={registered}>Emirate</Label>
        <FormSelect control={control} name="emirate" id="emirate" ariaLabel="Emirate" options={EMIRATES} ariaDescribedBy={errors.emirate ? fieldErrorId("emirate") : undefined} />
        <FieldError name="emirate" message={errors.emirate?.message} />
      </div>
      {question("vatRegistered", "Is the business registered for VAT?", REGISTERED)}
      {registered && text("trn", "VAT number (TRN)", true, { inputMode: "numeric" })}
      {registered && question("pricesIncludeVat", "When you type a price, is VAT already in it?", IN_PRICES)}
      <DocumentFormFooter cancelHref={`/b/${businessId}/overview`}><Button type="submit" loading={isSubmitting}>Save</Button></DocumentFormFooter>
    </form>
  );
}

"use client";
import { FormError } from "@/components/form-error";

import Link from "@/components/ui/link";
import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { useSaveForm } from "@/hooks/use-save-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { businessInputSchema, type BusinessInput } from "@/core/businesses/business-input";
import { createBusinessAction } from "../actions";
import { FormSelect } from "@/components/ui/select";
import { saveAnswer } from "@/lib/action-result";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorId, fieldErrorProps, applyServerFieldErrors, focusFirstInvalidField } from "@/lib/form-errors";

type Values = BusinessInput;

const COUNTRY_OPTIONS = ["United Arab Emirates", "Saudi Arabia", "Oman", "Qatar", "Bahrain", "Kuwait"].map((country) => ({ value: country, label: country }));
const CURRENCY_OPTIONS = [
  { value: "AED", label: "AED — UAE Dirham" },
  { value: "SAR", label: "SAR — Saudi Riyal" },
  { value: "USD", label: "USD — US Dollar" },
  { value: "EUR", label: "EUR — Euro" },
];
export function BusinessForm() {
  const [serverError, setServerError] = useState("");
  const { register, handleSubmit, setError, control, unfinished, formState: { errors, isSubmitting } } = useSaveForm<Values>({
    resolver: zodResolver(businessInputSchema),
    // Validate on submit, then live as the user corrects fields. Blur validation
    // inserted error text that shifted the Save button mid-click.
    mode: "onSubmit",
    reValidateMode: "onChange",
    defaultValues: {
      name: "",
      country: "United Arab Emirates",
      currency: "AED",
      financialYearStartMonth: 1,
    },
  });

  async function submit(values: Values) {
    setServerError("");
    const result = await saveAnswer(createBusinessAction(values));
    if (result.fieldErrors) applyServerFieldErrors(setError, result.fieldErrors);
    if (result.error) setServerError(result.error);
  }

  return (
    <form onSubmit={handleSubmit(submit, focusFirstInvalidField)} className="space-y-7" noValidate>
      <UnfinishedBanner unfinished={unfinished} />{serverError && <FormError message={serverError} />}
      <section className="border-b border-border pb-7">
        <h2 className="text-base font-semibold">Business details</h2>
        <div className="mt-5 grid gap-5 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="name" required>Business name</Label><Input id="name" autoFocus {...register("name")} {...fieldErrorProps("name", errors.name)} /><FieldError name="name" message={errors.name?.message} /></div>
          <div className="space-y-1.5"><Label htmlFor="country">Country</Label><FormSelect searchable control={control} name="country" id="country" ariaLabel="Country" options={COUNTRY_OPTIONS} /></div>
          <div className="space-y-1.5"><Label htmlFor="currency">Currency</Label><FormSelect searchable control={control} name="currency" id="currency" ariaLabel="Currency" options={CURRENCY_OPTIONS} ariaDescribedBy={errors.currency ? fieldErrorId("currency") : undefined} /><FieldError name="currency" message={errors.currency?.message} /></div>
        </div>
      </section>
      <div className="flex justify-end gap-2"><Button press asChild variant="ghost"><Link href="/businesses">Cancel</Link></Button><Button type="submit" loading={isSubmitting}>Create business</Button></div>
    </form>
  );
}

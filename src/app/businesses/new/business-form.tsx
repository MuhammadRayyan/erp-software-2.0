"use client";
import { FormError } from "@/components/form-error";

import Link from "@/components/ui/link";
import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { ChevronDown, LoaderCircle } from "lucide-react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { newBusinessInputSchema, type NewBusinessInput } from "./new-business-input";
import { emirateLabels, emirates } from "@/modules/tax/uae-vat-config";
import { InfoTip } from "@/components/ui/info-tip";
import { cn } from "@/lib/cn";
import { createBusinessAction } from "../actions";
import { FormSelect, Select } from "@/components/ui/select";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorId, fieldErrorProps, applyServerFieldErrors, focusFirstInvalidField } from "@/lib/form-errors";

type Values = NewBusinessInput;

const COUNTRY_OPTIONS = ["United Arab Emirates", "Saudi Arabia", "Oman", "Qatar", "Bahrain", "Kuwait"].map((country) => ({ value: country, label: country }));
const CURRENCY_OPTIONS = [
  { value: "AED", label: "AED — UAE Dirham" },
  { value: "SAR", label: "SAR — Saudi Riyal" },
  { value: "USD", label: "USD — US Dollar" },
  { value: "EUR", label: "EUR — Euro" },
];
const MONTH_OPTIONS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"].map((month, index) => ({ value: String(index + 1), label: month }));
const EMIRATE_OPTIONS = [{ value: "", label: "Choose…" }, ...emirates.map((emirate) => ({ value: emirate, label: emirateLabels[emirate] }))];

export function BusinessForm() {
  const [serverError, setServerError] = useState("");
  const [showDetails, setShowDetails] = useState(false);
  const { register, handleSubmit, setError, setValue, control, formState: { errors, isSubmitting } } = useForm<Values>({
    resolver: zodResolver(newBusinessInputSchema),
    // Validate on submit, then live as the user corrects fields. Blur validation
    // inserted error text that shifted the Save button mid-click.
    mode: "onSubmit",
    reValidateMode: "onChange",
    defaultValues: {
      name: "",
      country: "United Arab Emirates",
      currency: "AED",
      financialYearStartMonth: 1,
      addressLine1: "",
      city: "",
      emirate: "",
      vatStatus: "later",
      trn: "",
      vatEffectiveDate: "",
    },
  });
  const vatStatus = useWatch({ control, name: "vatStatus" });

  async function submit(values: Values) {
    setServerError("");
    if (!showDetails) values = { ...values, addressLine1: "", city: "", emirate: "", vatStatus: "later", trn: "", vatEffectiveDate: "" };
    const result = await createBusinessAction(values);
    if (result.fieldErrors) applyServerFieldErrors(setError, result.fieldErrors);
    if (result.error) setServerError(result.error);
  }

  return (
    <form onSubmit={handleSubmit(submit, focusFirstInvalidField)} className="space-y-7" noValidate>
      {serverError && <FormError message={serverError} />}
      <section className="border-b border-border pb-7">
        <h2 className="text-base font-semibold">Business details</h2><p className="mt-1 text-sm text-muted-foreground">Only the name is needed now. Everything can be changed later in Settings.</p>
        <div className="mt-5 grid gap-5 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="name" required>Business name</Label><Input id="name" autoFocus {...register("name")} {...fieldErrorProps("name", errors.name)} /><FieldError name="name" message={errors.name?.message} /></div>
          <div className="space-y-1.5"><Label htmlFor="country">Country</Label><FormSelect searchable control={control} name="country" id="country" ariaLabel="Country" options={COUNTRY_OPTIONS} /></div>
          <div className="space-y-1.5"><Label htmlFor="currency">Currency</Label><FormSelect searchable control={control} name="currency" id="currency" ariaLabel="Currency" options={CURRENCY_OPTIONS} ariaDescribedBy={errors.currency ? fieldErrorId("currency") : undefined} /><FieldError name="currency" message={errors.currency?.message} /></div>
          <div className="space-y-1.5"><Label htmlFor="financialYearStartMonth">Financial year starts</Label><Controller control={control} name="financialYearStartMonth" render={({ field }) => <Select ref={field.ref} id="financialYearStartMonth" ariaLabel="Financial year starts" value={String(field.value)} onValueChange={(value) => field.onChange(Number(value))} options={MONTH_OPTIONS} />} /></div>
        </div>
      </section>
      <section className="border-b border-border pb-7">
        <button
          type="button"
          onClick={() => {
            // Closing the section drops its answers, so hidden fields can never block creating the business.
            if (showDetails) setValue("vatStatus", "later");
            setShowDetails((value) => !value);
          }}
          aria-expanded={showDetails}
          className="flex w-full items-center justify-between text-left"
        >
          <span>
            <span className="block text-base font-semibold">Address and VAT <span className="text-sm font-normal text-muted-foreground">(optional)</span></span>
            <span className="mt-1 block text-sm text-muted-foreground">Add them now to skip two setup steps, or later in Settings.</span>
          </span>
          <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform", showDetails && "rotate-180")} />
        </button>
        {showDetails ? (
          <div className="mt-5 grid gap-5 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="addressLine1">Address</Label><Input id="addressLine1" placeholder="Building, street" {...register("addressLine1")} /></div>
            <div className="space-y-1.5"><Label htmlFor="city">City</Label><Input id="city" {...register("city")} /></div>
            <div className="space-y-1.5"><Label htmlFor="emirate" required={vatStatus === "yes"}>Emirate</Label><FormSelect control={control} name="emirate" id="emirate" ariaLabel="Emirate" options={EMIRATE_OPTIONS} ariaDescribedBy={errors.emirate ? fieldErrorId("emirate") : undefined} /><FieldError name="emirate" message={errors.emirate?.message} /></div>
            <fieldset className="space-y-2 sm:col-span-2">
              <legend className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
                Is the business VAT registered?
                <InfoTip label="About VAT registration">Decides whether invoices show VAT and a TRN. You can change it later under Settings → Tax.</InfoTip>
              </legend>
              <div className="flex flex-wrap gap-2">
                {([["yes", "Yes"], ["no", "No"], ["later", "Decide later"]] as const).map(([value, label]) => (
                  <label key={value} className={cn("cursor-pointer rounded-md border px-3 py-1.5 text-sm transition-colors", vatStatus === value ? "border-primary bg-accent text-accent-foreground" : "border-border bg-surface hover:bg-surface-muted")}>
                    <input type="radio" value={value} className="sr-only" {...register("vatStatus")} />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>
            {vatStatus === "yes" ? (
              <>
                <div className="space-y-1.5"><Label htmlFor="trn" required>TRN (15 digits)</Label><Input id="trn" inputMode="numeric" {...register("trn")} {...fieldErrorProps("trn", errors.trn)} /><FieldError name="trn" message={errors.trn?.message} /></div>
                <div className="space-y-1.5"><Label htmlFor="vatEffectiveDate" required>Registered since</Label><Input id="vatEffectiveDate" type="date" {...register("vatEffectiveDate")} {...fieldErrorProps("vatEffectiveDate", errors.vatEffectiveDate)} /><FieldError name="vatEffectiveDate" message={errors.vatEffectiveDate?.message} /></div>
              </>
            ) : null}
          </div>
        ) : null}
      </section>
      <div className="flex justify-end gap-2"><Button press asChild variant="ghost"><Link href="/businesses">Cancel</Link></Button><Button type="submit" disabled={isSubmitting}>{isSubmitting && <LoaderCircle className="size-4 animate-spin" />} Create business</Button></div>
    </form>
  );
}

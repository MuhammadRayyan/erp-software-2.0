"use client";
import { FormError } from "@/components/form-error";

import Link from "@/components/ui/link";
import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { ChevronDown, LoaderCircle } from "lucide-react";
import { useForm, useWatch } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { newBusinessInputSchema, type NewBusinessInput } from "./new-business-input";
import { emirateLabels, emirates } from "@/modules/tax/uae-vat-config";
import { InfoTip } from "@/components/ui/info-tip";
import { cn } from "@/lib/cn";
import { createBusinessAction } from "../actions";
import { SelectNative } from "@/components/ui/select-native";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps, applyServerFieldErrors, focusFirstInvalidField } from "@/lib/form-errors";

type Values = NewBusinessInput;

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
          <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="name">Business name</Label><Input id="name" autoFocus {...register("name")} {...fieldErrorProps("name", errors.name)} /><FieldError name="name" message={errors.name?.message} /></div>
          <div className="space-y-1.5"><Label htmlFor="country">Country</Label><SelectNative id="country"  {...register("country")}><option>United Arab Emirates</option><option>Saudi Arabia</option><option>Oman</option><option>Qatar</option><option>Bahrain</option><option>Kuwait</option></SelectNative></div>
          <div className="space-y-1.5"><Label htmlFor="currency">Currency</Label><SelectNative id="currency"  {...register("currency")}><option value="AED">AED — UAE Dirham</option><option value="SAR">SAR — Saudi Riyal</option><option value="USD">USD — US Dollar</option><option value="EUR">EUR — Euro</option></SelectNative><FieldError name="currency" message={errors.currency?.message} /></div>
          <div className="space-y-1.5"><Label htmlFor="financialYearStartMonth">Financial year starts</Label><SelectNative id="financialYearStartMonth"  {...register("financialYearStartMonth", { valueAsNumber: true })}>{["January","February","March","April","May","June","July","August","September","October","November","December"].map((month, index) => <option value={index + 1} key={month}>{month}</option>)}</SelectNative></div>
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
            <div className="space-y-1.5"><Label htmlFor="emirate">Emirate</Label><SelectNative id="emirate" {...register("emirate")} {...fieldErrorProps("emirate", errors.emirate)}><option value="">Choose…</option>{emirates.map((emirate) => <option key={emirate} value={emirate}>{emirateLabels[emirate]}</option>)}</SelectNative><FieldError name="emirate" message={errors.emirate?.message} /></div>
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
                <div className="space-y-1.5"><Label htmlFor="trn">TRN (15 digits)</Label><Input id="trn" inputMode="numeric" {...register("trn")} {...fieldErrorProps("trn", errors.trn)} /><FieldError name="trn" message={errors.trn?.message} /></div>
                <div className="space-y-1.5"><Label htmlFor="vatEffectiveDate">Registered since</Label><Input id="vatEffectiveDate" type="date" {...register("vatEffectiveDate")} {...fieldErrorProps("vatEffectiveDate", errors.vatEffectiveDate)} /><FieldError name="vatEffectiveDate" message={errors.vatEffectiveDate?.message} /></div>
              </>
            ) : null}
          </div>
        ) : null}
      </section>
      <div className="flex justify-end gap-2"><Button press asChild variant="ghost"><Link href="/businesses">Cancel</Link></Button><Button type="submit" disabled={isSubmitting}>{isSubmitting && <LoaderCircle className="size-4 animate-spin" />} Create business</Button></div>
    </form>
  );
}

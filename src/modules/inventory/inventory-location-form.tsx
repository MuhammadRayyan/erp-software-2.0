"use client";

import { DocumentFormFooter } from "@/components/document-form-footer";
import { FormError } from "@/components/form-error";

import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller } from "react-hook-form";
import { useSaveForm } from "@/hooks/use-save-form";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { FormRevealField } from "@/components/ui/reveal-field";
import { saveInventoryLocationAction } from "./actions";
import { inventoryLocationInputSchema, type InventoryLocationInput } from "./inventory-location-input";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { saveAnswer } from "@/lib/action-result";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps, applyServerFieldErrors, focusFirstInvalidField } from "@/lib/form-errors";

export function InventoryLocationForm({ businessId, locationId, initial }: { businessId: string; locationId?: string; initial: InventoryLocationInput }) {
  const [serverError, setServerError] = useState("");
  const form = useSaveForm<InventoryLocationInput>({ resolver: zodResolver(inventoryLocationInputSchema), defaultValues: initial });
  const { register, control, handleSubmit, setError, setValue, formState: { errors, isSubmitting } } = form;
  async function save(values: InventoryLocationInput) { setServerError(""); const result = await saveAnswer(saveInventoryLocationAction(businessId, locationId ?? null, values)); if (result.fieldErrors) applyServerFieldErrors(setError, result.fieldErrors); if (result.error) setServerError(result.error); }
  return <form onSubmit={handleSubmit(save, focusFirstInvalidField)} className="max-w-3xl space-y-7" noValidate><UnfinishedBanner unfinished={form.unfinished} />{serverError && <FormError message={serverError} />}<section className="border-b border-border pb-7"><h2 className="text-base font-semibold">Location details</h2><div className="mt-5 grid gap-5 sm:grid-cols-2"><div className="space-y-1.5"><Label htmlFor="code" required>Code</Label><Input id="code" {...register("code")} {...fieldErrorProps("code", errors.code)} /><FieldError name="code" message={errors.code?.message} /></div><div className="space-y-1.5"><Label htmlFor="name" required>Name</Label><Input id="name" {...register("name")} {...fieldErrorProps("name", errors.name)} /><FieldError name="name" message={errors.name?.message} /></div><FormRevealField control={control} setValue={setValue} names={["address"]} label="Address" className="sm:col-span-2" contentClassName={FIELD_WIDTH.lg}><Input id="address" aria-label="Address" {...register("address")} {...fieldErrorProps("address", errors.address)} /><FieldError name="address" message={errors.address?.message} /></FormRevealField></div></section><div className="flex flex-wrap gap-5"><Controller control={control} name="isDefault" render={({ field }) => <CheckboxField checked={Boolean(field.value)} onCheckedChange={(c) => field.onChange(Boolean(c))} label="Default location" />} /><Controller control={control} name="isActive" render={({ field }) => <CheckboxField checked={Boolean(field.value)} onCheckedChange={(c) => field.onChange(Boolean(c))} label="Active" />} /></div><DocumentFormFooter cancelHref={locationId ? `/b/${businessId}/inventory/locations/${locationId}` : `/b/${businessId}/inventory/locations`}><Button permission={"save"} type="submit" loading={isSubmitting}>{locationId ? "Save changes" : "Create location"}</Button></DocumentFormFooter></form>;
}

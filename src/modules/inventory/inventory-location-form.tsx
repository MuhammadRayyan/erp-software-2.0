"use client";
import { FormError } from "@/components/form-error";

import Link from "@/components/ui/link";
import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { LoaderCircle } from "lucide-react";
import { Controller, useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { saveInventoryLocationAction } from "./actions";
import { inventoryLocationInputSchema, type InventoryLocationInput } from "./inventory-location-input";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps, applyServerFieldErrors, focusFirstInvalidField } from "@/lib/form-errors";

export function InventoryLocationForm({ businessId, locationId, initial }: { businessId: string; locationId?: string; initial: InventoryLocationInput }) {
  const [serverError, setServerError] = useState("");
  const form = useForm<InventoryLocationInput>({ resolver: zodResolver(inventoryLocationInputSchema), defaultValues: initial });
  const { register, control, handleSubmit, setError, formState: { errors, isSubmitting, isDirty, isSubmitSuccessful } } = form;
  useUnsavedChanges(isDirty && !isSubmitSuccessful);
  async function save(values: InventoryLocationInput) { setServerError(""); const result = await saveInventoryLocationAction(businessId, locationId ?? null, values); if (result.fieldErrors) applyServerFieldErrors(setError, result.fieldErrors); if (result.error) setServerError(result.error); }
  return <form onSubmit={handleSubmit(save, focusFirstInvalidField)} className="max-w-3xl space-y-7" noValidate>{serverError && <FormError message={serverError} />}<section className="border-b border-border pb-7"><h2 className="text-base font-semibold">Location details</h2><div className="mt-5 grid gap-5 sm:grid-cols-2"><div className="space-y-1.5"><Label htmlFor="code">Code</Label><Input id="code" {...register("code")} {...fieldErrorProps("code", errors.code)} /><FieldError name="code" message={errors.code?.message} /></div><div className="space-y-1.5"><Label htmlFor="name">Name</Label><Input id="name" {...register("name")} {...fieldErrorProps("name", errors.name)} /><FieldError name="name" message={errors.name?.message} /></div><div className="space-y-1.5 sm:col-span-2"><Label htmlFor="address">Address <span className="font-normal text-muted-foreground">(optional)</span></Label><Input id="address" {...register("address")} /></div></div></section><div className="flex flex-wrap gap-5"><label className="flex items-center gap-2 text-sm cursor-pointer select-none"><Controller control={control} name="isDefault" render={({ field }) => <Checkbox checked={Boolean(field.value)} onCheckedChange={(c) => field.onChange(Boolean(c))} aria-label="Default location" />} /> Default location</label><label className="flex items-center gap-2 text-sm cursor-pointer select-none"><Controller control={control} name="isActive" render={({ field }) => <Checkbox checked={Boolean(field.value)} onCheckedChange={(c) => field.onChange(Boolean(c))} aria-label="Active" />} /> Active</label></div><div className="flex justify-between border-t border-border pt-4"><Button press asChild variant="ghost"><Link href={locationId ? `/b/${businessId}/inventory/locations/${locationId}` : `/b/${businessId}/inventory/locations`}>Cancel</Link></Button><Button permission={"save"} type="submit" disabled={isSubmitting}>{isSubmitting && <LoaderCircle className="size-4 animate-spin" />} {locationId ? "Save changes" : "Create location"}</Button></div></form>;
}

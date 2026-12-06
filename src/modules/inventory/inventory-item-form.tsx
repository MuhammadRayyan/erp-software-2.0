"use client";

import { DocumentFormFooter } from "@/components/document-form-footer";
import { FormError } from "@/components/form-error";

import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { LoaderCircle } from "lucide-react";
import { useForm, Controller } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { FormSelect } from "@/components/ui/select";
import { saveInventoryItemAction } from "./actions";
import { inventoryItemInputSchema, type InventoryItemInput } from "./inventory-item-input";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps, fieldErrorId, applyServerFieldErrors, focusFirstInvalidField } from "@/lib/form-errors";
import { ItemReadinessHints } from "@/modules/einvoicing/ui/readiness-hints";

type AccountOption = { id: string; name: string };

type UnitOption = { id: string; code: string; name: string };

const ITEM_TYPE_OPTIONS = [
  { value: "G", label: "Goods" },
  { value: "S", label: "Services" },
  { value: "B", label: "Goods and services" },
];

export function InventoryItemForm({ businessId, itemId, salesAccounts, assetAccounts, expenseAccounts, units, initial }: { businessId: string; itemId?: string; salesAccounts: AccountOption[]; assetAccounts: AccountOption[]; expenseAccounts: AccountOption[]; units: UnitOption[]; initial: InventoryItemInput }) {
  const [serverError, setServerError] = useState("");
  const form = useForm<InventoryItemInput>({
    resolver: zodResolver(inventoryItemInputSchema),
    // Validate on submit, then live as the user corrects fields. Blur validation
    // inserted error text that shifted the Save button mid-click.
    mode: "onSubmit",
    reValidateMode: "onChange",
    defaultValues: initial,
  });
  const { register, control, handleSubmit, setError, formState: { errors, isSubmitting, isDirty, isSubmitSuccessful } } = form;
  useUnsavedChanges(isDirty && !isSubmitSuccessful);
  async function save(values: InventoryItemInput) {
    setServerError("");
    const result = await saveInventoryItemAction(businessId, itemId ?? null, values);
    if (result.fieldErrors) applyServerFieldErrors(setError, result.fieldErrors);
    if (result.error) setServerError(result.error);
  }
  return <form onSubmit={handleSubmit(save, focusFirstInvalidField)} className="space-y-7" noValidate>
    {serverError && <FormError message={serverError} />}
    <section className="border-b border-border pb-7"><h2 className="text-base font-semibold">Item details</h2><div className="mt-5 grid gap-5 md:grid-cols-3">
      <div className="space-y-1.5"><Label htmlFor="sku">SKU <span className="font-normal text-muted-foreground">(optional)</span></Label><Input id="sku" {...register("sku")} {...fieldErrorProps("sku", errors.sku)} /><FieldError name="sku" message={errors.sku?.message} /></div>
      <div className="space-y-1.5 md:col-span-2"><Label htmlFor="name" required>Item name</Label><Input id="name" {...register("name")} {...fieldErrorProps("name", errors.name)} /><FieldError name="name" message={errors.name?.message} /></div>
      <div className="space-y-1.5"><Label htmlFor="unitId" required>Unit</Label><FormSelect searchable control={control} name="unitId" id="unitId" ariaLabel="Unit" ariaDescribedBy={errors.unitId ? fieldErrorId("unitId") : undefined} options={[{ value: "", label: "Choose unit" }, ...units.map((unit) => ({ value: unit.id, label: `${unit.code} — ${unit.name}` }))]} /><FieldError name="unitId" message={errors.unitId?.message} /></div>
      <div className="space-y-1.5"><Label htmlFor="salesPrice">Sales price <span className="font-normal text-muted-foreground">(optional)</span></Label><Input id="salesPrice" inputMode="decimal" {...register("salesPrice")} {...fieldErrorProps("salesPrice", errors.salesPrice)} /><FieldError name="salesPrice" message={errors.salesPrice?.message} /></div>
      <div className="space-y-1.5"><Label htmlFor="purchasePrice">Purchase price <span className="font-normal text-muted-foreground">(optional)</span></Label><Input id="purchasePrice" inputMode="decimal" {...register("purchasePrice")} {...fieldErrorProps("purchasePrice", errors.purchasePrice)} /><FieldError name="purchasePrice" message={errors.purchasePrice?.message} /></div>
      <div className="space-y-1.5 md:col-span-3"><Label htmlFor="description">Description <span className="font-normal text-muted-foreground">(optional)</span></Label><Textarea id="description" rows={3} {...register("description")} {...fieldErrorProps("description", errors.description)} /><FieldError name="description" message={errors.description?.message} /></div>
    </div></section>
    <section className="border-b border-border pb-7"><h2 className="text-base font-semibold">E-invoicing</h2><p className="mt-1 text-xs text-muted-foreground">Used on UAE e-invoices (PINT AE). Goods need an HS code; services need a service accounting code (SAC).</p><div className="mt-5 grid gap-5 md:grid-cols-3">
      <div className="space-y-1.5"><Label htmlFor="itemType">Item type</Label><FormSelect control={control} name="itemType" id="itemType" ariaLabel="Item type" options={ITEM_TYPE_OPTIONS} /></div>
      <div className="space-y-1.5"><Label htmlFor="hsCode">HS code <span className="font-normal text-muted-foreground">(goods)</span></Label><Input id="hsCode" inputMode="numeric" placeholder="e.g. 847130" {...register("hsCode")} {...fieldErrorProps("hsCode", errors.hsCode)} /><FieldError name="hsCode" message={errors.hsCode?.message} /></div>
      <div className="space-y-1.5"><Label htmlFor="serviceAccountingCode">Service accounting code <span className="font-normal text-muted-foreground">(services)</span></Label><Input id="serviceAccountingCode" placeholder="e.g. 998313" {...register("serviceAccountingCode")} {...fieldErrorProps("serviceAccountingCode", errors.serviceAccountingCode)} /><FieldError name="serviceAccountingCode" message={errors.serviceAccountingCode?.message} /></div>
      <div className="md:col-span-3"><ItemReadinessHints control={control} /></div>
    </div></section>
    <section className="form-section"><h2 className="text-base font-semibold">Accounting</h2><div className="mt-4 grid gap-4 md:grid-cols-3">
      <div className="space-y-1.5">
        <Label htmlFor="salesAccountId" required>Sales account</Label>
        <Controller
          control={control}
          name="salesAccountId"
          render={({ field }) => (
            <Combobox ref={field.ref}
              id="salesAccountId"
              ariaInvalid={!!errors.salesAccountId} ariaDescribedBy={errors.salesAccountId ? fieldErrorId("salesAccountId") : undefined}
              value={field.value ?? ""}
              onValueChange={field.onChange}
              options={salesAccounts.map((a) => ({ value: a.id, label: a.name }))}
              placeholder="Select sales account…"
              searchPlaceholder="Search sales accounts…"
            />
          )}
        />
        <FieldError name="salesAccountId" message={errors.salesAccountId?.message} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="inventoryAssetAccountId" required>Inventory Asset</Label>
        <Controller
          control={control}
          name="inventoryAssetAccountId"
          render={({ field }) => (
            <Combobox ref={field.ref}
              id="inventoryAssetAccountId"
              ariaInvalid={!!errors.inventoryAssetAccountId} ariaDescribedBy={errors.inventoryAssetAccountId ? fieldErrorId("inventoryAssetAccountId") : undefined}
              value={field.value ?? ""}
              onValueChange={field.onChange}
              options={assetAccounts.map((a) => ({ value: a.id, label: a.name }))}
              placeholder="Select asset account…"
              searchPlaceholder="Search asset accounts…"
            />
          )}
        />
        <FieldError name="inventoryAssetAccountId" message={errors.inventoryAssetAccountId?.message} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="costOfSalesAccountId" required>Cost of Sales</Label>
        <Controller
          control={control}
          name="costOfSalesAccountId"
          render={({ field }) => (
            <Combobox ref={field.ref}
              id="costOfSalesAccountId"
              ariaInvalid={!!errors.costOfSalesAccountId} ariaDescribedBy={errors.costOfSalesAccountId ? fieldErrorId("costOfSalesAccountId") : undefined}
              value={field.value ?? ""}
              onValueChange={field.onChange}
              options={expenseAccounts.map((a) => ({ value: a.id, label: a.name }))}
              placeholder="Select expense account…"
              searchPlaceholder="Search expense accounts…"
            />
          )}
        />
        <FieldError name="costOfSalesAccountId" message={errors.costOfSalesAccountId?.message} />
      </div>
    </div></section>
    <Controller
      control={control}
      name="isActive"
      render={({ field }) => (
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <Checkbox
            checked={Boolean(field.value)}
            onCheckedChange={(checked) => field.onChange(Boolean(checked))}
          />
          <span>Active item</span>
        </label>
      )}
    />
    <DocumentFormFooter cancelHref={itemId ? `/b/${businessId}/inventory/items/${itemId}` : `/b/${businessId}/inventory/items`}><Button permission={"save"} type="submit" disabled={isSubmitting}>{isSubmitting && <LoaderCircle className="size-4 animate-spin" />} {itemId ? "Save changes" : "Create item"}</Button></DocumentFormFooter>
  </form>;
}

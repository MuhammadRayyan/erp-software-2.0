"use client";

import { DocumentFormFooter } from "@/components/document-form-footer";
import { FormError } from "@/components/form-error";

import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useWatch, Controller } from "react-hook-form";
import { useSaveForm } from "@/hooks/use-save-form";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { FormRevealField } from "@/components/ui/reveal-field";
import { cn } from "@/lib/cn";
import { InfoTip } from "@/components/ui/info-tip";
import { Textarea } from "@/components/ui/textarea";
import { FormSelect } from "@/components/ui/select";
import { saveInventoryItemAction } from "./actions";
import { inventoryItemInputSchema, type InventoryItemInput } from "./inventory-item-input";
import { useActionPermission } from "@/components/permissions-provider";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { saveAnswer } from "@/lib/action-result";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps, fieldErrorId, applyServerFieldErrors, focusFirstInvalidField } from "@/lib/form-errors";
import { ItemReadinessHints } from "@/modules/einvoicing/ui/readiness-hints";

type AccountOption = { id: string; name: string };

type LocationOption = { id: string; code: string; name: string };

type UnitOption = { id: string; code: string; name: string };

const ITEM_TYPE_OPTIONS = [
  { value: "G", label: "Goods" },
  { value: "S", label: "Services" },
  { value: "B", label: "Goods and services" },
];

export function InventoryItemForm({ businessId, itemId, salesAccounts, assetAccounts, expenseAccounts, units, openingLocations, offersOpeningStock = false, stock, initial }: { businessId: string; itemId?: string; salesAccounts: AccountOption[]; assetAccounts: AccountOption[]; expenseAccounts: AccountOption[]; units: UnitOption[]; /** The active locations, default first; empty while the business has only one. */ openingLocations?: LocationOption[]; /** Inventory is in the business's menu. */ offersOpeningStock?: boolean; /** What an item that has moved has in stock, "4 pcs": a new unit is asked about. */ stock?: { quantity: string; unit: string }; initial: InventoryItemInput }) {
  const [serverError, setServerError] = useState("");
  const form = useSaveForm<InventoryItemInput>({
    resolver: zodResolver(inventoryItemInputSchema),
    // Validate on submit, then live as the user corrects fields. Blur validation
    // inserted error text that shifted the Save button mid-click.
    mode: "onSubmit",
    reValidateMode: "onChange",
    defaultValues: initial,
  });
  const { register, control, handleSubmit, setError, setValue, formState: { errors, isSubmitting } } = form;
  // HS code applies to goods, the service accounting code to services; both show for mixed items.
  const itemType = useWatch({ control, name: "itemType" });
  const [unitQuestion, setUnitQuestion] = useState<{ next: string; answer: (agreed: boolean) => void } | null>(null);
  // Opening stock is posted with the new item; an existing item takes a stock adjustment.
  const canPost = useActionPermission("post");
  async function save(values: InventoryItemInput) {
    setServerError("");
    if (stock && values.unitId !== initial.unitId) {
      const agreed = await new Promise<boolean>((resolve) => setUnitQuestion({ next: units.find((unit) => unit.id === values.unitId)?.code ?? "", answer: resolve }));
      setUnitQuestion(null);
      if (!agreed) return;
    }
    const result = await saveAnswer(saveInventoryItemAction(businessId, itemId ?? null, values));
    if (result.fieldErrors) applyServerFieldErrors(setError, result.fieldErrors);
    if (result.error) setServerError(result.error);
  }
  return <form onSubmit={handleSubmit(save, focusFirstInvalidField)} className="space-y-7" noValidate>
    <ConfirmDialog
      open={Boolean(unitQuestion)}
      onOpenChange={(open) => { if (!open) unitQuestion?.answer(false); }}
      title={`Change ${stock?.unit} to ${unitQuestion?.next}?`}
      description={`The numbers stay: ${stock?.quantity} ${stock?.unit} in stock become ${stock?.quantity} ${unitQuestion?.next}, and so does the item's history.`}
      confirmLabel={`Change to ${unitQuestion?.next}`}
      tone="warning"
      onConfirm={() => unitQuestion?.answer(true)}
    />
    <UnfinishedBanner unfinished={form.unfinished} />
    {serverError && <FormError message={serverError} />}
    <section className="border-b border-border pb-7"><h2 className="text-base font-semibold">Item details</h2><div className="mt-5 space-y-5">
      <div className="flex flex-wrap gap-5">
        <div className={cn("space-y-1.5", FIELD_WIDTH.sm)}><Label htmlFor="sku">SKU</Label><Input id="sku" {...register("sku")} {...fieldErrorProps("sku", errors.sku)} /><FieldError name="sku" message={errors.sku?.message} /></div>
        <div className={cn("min-w-0 flex-1 space-y-1.5", FIELD_WIDTH.lg)}><Label htmlFor="name" required>Item name</Label><Input id="name" {...register("name")} {...fieldErrorProps("name", errors.name)} /><FieldError name="name" message={errors.name?.message} /></div>
      </div>
      <div className="flex flex-wrap gap-5">
        <div className={cn("space-y-1.5", FIELD_WIDTH.sm)}><Label htmlFor="itemType">Item type</Label><FormSelect control={control} name="itemType" id="itemType" ariaLabel="Item type" ariaDescribedBy={errors.itemType ? fieldErrorId("itemType") : undefined} options={ITEM_TYPE_OPTIONS} onValueChange={(value) => { if (value === "S") for (const name of ["openingQuantity", "openingUnitCost"] as const) setValue(name, ""); }} /><FieldError name="itemType" message={errors.itemType?.message} /></div>
        <div className={cn("space-y-1.5", FIELD_WIDTH.md)}><Label htmlFor="unitId" required>Unit</Label><FormSelect searchable control={control} name="unitId" id="unitId" ariaLabel="Unit" ariaDescribedBy={errors.unitId ? fieldErrorId("unitId") : undefined} options={[{ value: "", label: "Choose unit" }, ...units.map((unit) => ({ value: unit.id, label: `${unit.code} — ${unit.name}` }))]} /><FieldError name="unitId" message={errors.unitId?.message} /></div>
      </div>
      <div className="flex flex-wrap gap-5">
        <div className={cn("space-y-1.5", FIELD_WIDTH.sm)}><Label htmlFor="salesPrice">Sales price</Label><Input id="salesPrice" inputMode="decimal" className="money text-right" {...register("salesPrice")} {...fieldErrorProps("salesPrice", errors.salesPrice)} /><FieldError name="salesPrice" message={errors.salesPrice?.message} /></div>
        <div className={cn("space-y-1.5", FIELD_WIDTH.sm)}><Label htmlFor="purchasePrice">Purchase price</Label><Input id="purchasePrice" inputMode="decimal" className="money text-right" {...register("purchasePrice")} {...fieldErrorProps("purchasePrice", errors.purchasePrice)} /><FieldError name="purchasePrice" message={errors.purchasePrice?.message} /></div>
      </div>
      {!itemId && canPost && offersOpeningStock && itemType !== "S" && <FormRevealField control={control} setValue={setValue} names={["openingQuantity", "openingUnitCost", "openingDate", "openingLocationId"]} emptyValues={{ openingDate: initial.openingDate, openingLocationId: initial.openingLocationId }} label="Opening stock" contentClassName="flex flex-wrap gap-5">
        <div className={cn("space-y-1.5", FIELD_WIDTH.sm)}><Label htmlFor="openingQuantity">Quantity</Label><Input id="openingQuantity" inputMode="decimal" {...register("openingQuantity")} {...fieldErrorProps("openingQuantity", errors.openingQuantity)} /><FieldError name="openingQuantity" message={errors.openingQuantity?.message} /></div>
        <div className={cn("space-y-1.5", FIELD_WIDTH.sm)}><Label htmlFor="openingUnitCost">Unit cost</Label><Input id="openingUnitCost" inputMode="decimal" {...register("openingUnitCost")} {...fieldErrorProps("openingUnitCost", errors.openingUnitCost)} /><FieldError name="openingUnitCost" message={errors.openingUnitCost?.message} /></div>
        <div className={cn("space-y-1.5", FIELD_WIDTH.sm)}><Label htmlFor="openingDate">Date</Label><Input id="openingDate" type="date" {...register("openingDate")} {...fieldErrorProps("openingDate", errors.openingDate)} /><FieldError name="openingDate" message={errors.openingDate?.message} /></div>
        {Boolean(openingLocations?.length) && <div className={cn("space-y-1.5", FIELD_WIDTH.md)}><Label htmlFor="openingLocationId">Location</Label><FormSelect searchable control={control} name="openingLocationId" id="openingLocationId" ariaLabel="Location" options={openingLocations!.map((location) => ({ value: location.id, label: `${location.code} — ${location.name}` }))} /></div>}
      </FormRevealField>}
      <FormRevealField control={control} setValue={setValue} names={["description"]} label="Description" contentClassName={FIELD_WIDTH.lg}>
        <Textarea id="description" aria-label="Description" rows={3} {...register("description")} {...fieldErrorProps("description", errors.description)} /><FieldError name="description" message={errors.description?.message} />
      </FormRevealField>
    </div></section>
    <section className="border-b border-border pb-7"><div className="flex items-center gap-1.5"><h2 className="text-base font-semibold">E-invoicing</h2><InfoTip label="About e-invoicing codes">Used on UAE e-invoices. Goods need an HS code; services can add a service accounting code.</InfoTip></div><div className="mt-5 grid gap-5 md:grid-cols-3">
      {itemType !== "S" && <div className="space-y-1.5 erp-reveal"><Label htmlFor="hsCode">HS code</Label><Input id="hsCode" inputMode="numeric" {...register("hsCode")} {...fieldErrorProps("hsCode", errors.hsCode)} /><FieldError name="hsCode" message={errors.hsCode?.message} /></div>}
      {itemType !== "G" && <div className="space-y-1.5 erp-reveal"><Label htmlFor="serviceAccountingCode">Service accounting code</Label><Input id="serviceAccountingCode" {...register("serviceAccountingCode")} {...fieldErrorProps("serviceAccountingCode", errors.serviceAccountingCode)} /><FieldError name="serviceAccountingCode" message={errors.serviceAccountingCode?.message} /></div>}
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
      {itemType !== "S" && <div className="space-y-1.5">
        <Label htmlFor="inventoryAssetAccountId" required>Inventory asset</Label>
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
      </div>}
      <div className="space-y-1.5">
        <Label htmlFor="costOfSalesAccountId" required>Cost of sales</Label>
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
    <DocumentFormFooter cancelHref={itemId ? `/b/${businessId}/inventory/items/${itemId}` : `/b/${businessId}/inventory/items`}><Button permission={"save"} type="submit" loading={isSubmitting}>{itemId ? "Save changes" : "Create item"}</Button></DocumentFormFooter>
  </form>;
}

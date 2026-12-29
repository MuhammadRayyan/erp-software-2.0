"use client";

import { DocumentFormFooter } from "@/components/document-form-footer";
import { FormError } from "@/components/form-error";

import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useWatch } from "react-hook-form";
import { useSaveForm } from "@/hooks/use-save-form";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { FormRevealField } from "@/components/ui/reveal-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { saveStockAdjustmentAction } from "./stock-adjustment-actions";
import {
  stockAdjustmentInputSchema,
  type StockAdjustmentInput,
} from "./stock-adjustment-input";
import type { InventoryDocumentStatus } from "./inventory-document";
import { FormSelect } from "@/components/ui/select";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { saveAnswer } from "@/lib/action-result";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps, fieldErrorId, applyServerFieldErrors, focusFirstInvalidField } from "@/lib/form-errors";

type Item = {
  id: string;
  sku: string | null;
  name: string;
  unitName: string;
  purchasePriceMinor: number | null;
};

type Location = { id: string; code: string; name: string };
type Account = { id: string; name: string };
type Project = { id: string; code: string; name: string };

const REASON_OPTIONS = [
  { value: "Stock count correction", label: "Stock count correction" },
  { value: "Damaged", label: "Damaged" },
  { value: "Opening Balance", label: "Opening balance" },
  { value: "Other", label: "Other" },
];

const DIRECTIONS = [{ value: "in", label: "In" }, { value: "out", label: "Out" }];
const splitQuantity = (signed: string) => ({ direction: signed.startsWith("-") ? "out" : "in", quantity: signed.replace(/^[+-]/, "") });

export function StockAdjustmentForm({
  businessId,
  adjustmentId,
  status = "draft",
  items,
  locations,
  usesLocations,
  accounts,
  defaultAccountId,
  projects,
  initial,
}: {
  businessId: string;
  adjustmentId?: string;
  status?: InventoryDocumentStatus;
  items: Item[];
  locations: Location[];
  /** False while the business has only one location: the field is not shown and the server fills it in. */
  usesLocations: boolean;
  /** Expense and cost of sales accounts. */
  accounts: Account[];
  /** The business's inventory adjustment account, used while none is chosen. */
  defaultAccountId: string;
  projects: Project[];
  initial: StockAdjustmentInput;
}) {
  const [serverError, setServerError] = useState("");
  const form = useSaveForm<StockAdjustmentInput>({
    resolver: zodResolver(stockAdjustmentInputSchema),
    defaultValues: initial,
  });
  const {
    register,
    handleSubmit,
    setError,
    setValue,
    getValues,
    control,
    formState: { errors, isSubmitting },
  } = form;
  const reason = useWatch({ control, name: "reason" });
  const defaultAccountName = accounts.find((account) => account.id === defaultAccountId)?.name ?? "Default account";

  async function save(values: StockAdjustmentInput, intent: "draft" | "post") {
    setServerError("");
    const result = await saveAnswer(saveStockAdjustmentAction(businessId, adjustmentId ?? null, usesLocations ? values : { ...values, locationId: "" }, intent));
    if (result.fieldErrors) {
      applyServerFieldErrors(setError, result.fieldErrors);
    }
    if (result.error) setServerError(result.error);
  }

  return (
    <form className="space-y-7 max-w-none" noValidate>
      <UnfinishedBanner unfinished={form.unfinished} />
      {serverError && <FormError message={serverError} />}

      <section className="border-b border-border pb-7">
        <h2 className="text-base font-semibold">Adjustment details</h2>
        <div className="mt-5 grid gap-5 md:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="date" required>Date</Label>
            <Input id="date" type="date" {...register("date")} {...fieldErrorProps("date", errors.date)} />
            <FieldError name="date" message={errors.date?.message} />
          </div>
          {usesLocations && <div className="space-y-1.5">
            <Label htmlFor="locationId">Location</Label>
            <Controller
              control={control}
              name="locationId"
              render={({ field }) => (
                <Combobox ref={field.ref}
                  id="locationId"
                  ariaInvalid={!!errors.locationId} ariaDescribedBy={errors.locationId ? fieldErrorId("locationId") : undefined}
                  options={locations.map((location) => ({
                    value: location.id,
                    label: `${location.code} — ${location.name}`,
                  }))}
                  value={field.value ?? ""}
                  onValueChange={field.onChange}
                  placeholder="Choose location…"
                  searchPlaceholder="Search locations…"
                  emptyText="No locations found."
                />
              )}
            />
            <FieldError name="locationId" message={errors.locationId?.message} />
          </div>}
          <div className="space-y-1.5">
            <Label htmlFor="itemId" required>Inventory item</Label>
            <Controller
              control={control}
              name="itemId"
              render={({ field }) => (
                <Combobox ref={field.ref}
                  id="itemId"
                  ariaInvalid={!!errors.itemId} ariaDescribedBy={errors.itemId ? fieldErrorId("itemId") : undefined}
                  options={items.map((item) => ({
                    value: item.id,
                    label: `${item.sku ? `${item.sku} — ` : ""}${item.name}`,
                  }))}
                  value={field.value ?? ""}
                  onValueChange={field.onChange}
                  placeholder="Choose item…"
                  searchPlaceholder="Search inventory items…"
                  emptyText="No items found."
                />
              )}
            />
            <FieldError name="itemId" message={errors.itemId?.message} />
          </div>
          <Controller
            control={control}
            name="quantityChange"
            render={({ field }) => {
              // Kept as one signed quantity; typed as a choice and a plain number, which every phone keyboard can.
              const { direction, quantity } = splitQuantity(field.value);
              const set = (out: boolean, typed: string) => field.onChange(out ? `-${typed}` : typed);
              return (
                <div className="space-y-1.5">
                  <Label htmlFor="quantityChange" required>Quantity</Label>
                  <div className="flex gap-2">
                    {reason !== "Opening Balance" && (
                      <SegmentedControl ariaLabel="Direction" size="md" className="h-9 shrink-0" value={direction} onValueChange={(next) => set(next === "out", quantity)} options={DIRECTIONS} />
                    )}
                    <Input ref={field.ref} id="quantityChange" inputMode="decimal" value={quantity} onBlur={field.onBlur} onChange={(event) => set(reason !== "Opening Balance" && (direction === "out" || event.target.value.startsWith("-")), event.target.value.replace(/^[+-]+/, ""))} {...fieldErrorProps("quantityChange", errors.quantityChange)} />
                  </div>
                  <FieldError name="quantityChange" message={errors.quantityChange?.message} />
                </div>
              );
            }}
          />
          <div className="space-y-1.5">
            <Label htmlFor="reason" required>Reason</Label>
            <FormSelect
              control={control}
              name="reason"
              id="reason"
              ariaLabel="Reason"
              ariaDescribedBy={errors.reason ? fieldErrorId("reason") : undefined}
              options={REASON_OPTIONS}
              onValueChange={(value) => {
                setValue(value === "Opening Balance" ? "accountId" : "unitCost", "");
                // Opening stock only comes in.
                if (value === "Opening Balance") setValue("quantityChange", splitQuantity(getValues("quantityChange")).quantity, { shouldDirty: true });
              }}
            />
            <FieldError name="reason" message={errors.reason?.message} />
          </div>
          {reason === "Opening Balance" && (
            <div className="space-y-1.5">
              <Label htmlFor="unitCost" required>Unit cost</Label>
              <Input id="unitCost" inputMode="decimal" {...register("unitCost")} {...fieldErrorProps("unitCost", errors.unitCost)} />
              <FieldError name="unitCost" message={errors.unitCost?.message} />
            </div>
          )}
          {reason !== "Opening Balance" && (
            <FormRevealField className="col-span-full" control={control} setValue={setValue} names={["accountId"]} label="Account" contentClassName={FIELD_WIDTH.md}>
              <Controller
                control={control}
                name="accountId"
                render={({ field }) => (
                  <Combobox ref={field.ref}
                    id="accountId"
                    ariaLabel="Account"
                    options={accounts.map((account) => ({ value: account.id, label: account.name }))}
                    value={field.value ?? ""}
                    onValueChange={field.onChange}
                    allowClear
                    clearLabel={defaultAccountName}
                    placeholder={defaultAccountName}
                    searchPlaceholder="Search accounts…"
                    emptyText="No accounts found."
                  />
                )}
              />
            </FormRevealField>
          )}
          <FormRevealField className="col-span-full" control={control} setValue={setValue} names={["projectId"]} label="Project" contentClassName={FIELD_WIDTH.md}>
            <Controller
              control={control}
              name="projectId"
              render={({ field }) => (
                <Combobox ref={field.ref}
                  id="projectId"
                  ariaLabel="Project"
                  options={projects.map((project) => ({
                    value: project.id,
                    label: `${project.code} — ${project.name}`,
                  }))}
                  value={field.value ?? ""}
                  onValueChange={field.onChange}
                  allowClear
                  clearLabel="No project"
                  placeholder="No project"
                  searchPlaceholder="Search projects…"
                  emptyText="No projects found."
                />
              )}
            />
          </FormRevealField>
          <div className="space-y-1.5 md:col-span-2">
            <Label htmlFor="notes">
              Notes
            </Label>
            <Textarea id="notes" rows={2} {...register("notes")} {...fieldErrorProps("notes", errors.notes)} />
            <FieldError name="notes" message={errors.notes?.message} />
          </div>
        </div>
      </section>

      <DocumentFormFooter cancelHref={adjustmentId ? `/b/${businessId}/inventory/adjustments/${adjustmentId}` : `/b/${businessId}/inventory/adjustments`}>
        {status === "posted" ? (
          <Button permission={["save", "post"]}
            type="button"
            loading={isSubmitting}
            onClick={handleSubmit((values) => save(values, "post"), focusFirstInvalidField)}
          >
            Update posted adjustment
          </Button>
        ) : (
          <div className="flex gap-2">
            <Button press permission={"save"}
              type="button"
              variant="secondary"
              disabled={isSubmitting}
              onClick={handleSubmit((values) => save(values, "draft"), focusFirstInvalidField)}
            >
              Save draft
            </Button>
            <Button permission={["save", "post"]}
              type="button"
              loading={isSubmitting}
              onClick={handleSubmit((values) => save(values, "post"), focusFirstInvalidField)}
            >
              Post adjustment
            </Button>
          </div>
        )}
      </DocumentFormFooter>
    </form>
  );
}

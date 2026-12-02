"use client";
import { FormError } from "@/components/form-error";

import Link from "@/components/ui/link";
import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Columns3, LoaderCircle, Plus, Trash2 } from "lucide-react";
import { Controller, useFieldArray, useForm, useWatch } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { saveDeliveryNoteAction } from "./delivery-note-actions";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import {
  deliveryNoteInputSchema,
  type DeliveryNoteInput,
} from "./delivery-note-input";
import type { InventoryDocumentStatus } from "./inventory-document";
import { applyServerFieldErrors, focusFirstInvalidField } from "@/lib/form-errors";

type Item = { id: string; sku: string | null; name: string; unitName: string };
type Option = { id: string; name: string };
type Location = { id: string; code: string; name: string };
type Invoice = { id: string; number: string; customerId: string };
type Project = { id: string; code: string; name: string; customerId: string | null };


export function DeliveryNoteForm({
  businessId,
  deliveryId,
  status = "draft",
  customers,
  locations,
  items,
  invoices,
  projects,
  initial,
}: {
  businessId: string;
  deliveryId?: string;
  status?: InventoryDocumentStatus;
  customers: Option[];
  locations: Location[];
  items: Item[];
  invoices: Invoice[];
  projects: Project[];
  initial: DeliveryNoteInput;
}) {
  const [serverError, setServerError] = useState("");
  const [showProjects, setShowProjects] = useState(() =>
    initial.lines.some((line) => Boolean(line.projectId)),
  );
  const form = useForm<DeliveryNoteInput>({
    resolver: zodResolver(deliveryNoteInputSchema),
    defaultValues: initial,
  });
  const {
    register,
    handleSubmit,
    setError,
    setValue,
    control,
    formState: { isSubmitting, isDirty, isSubmitSuccessful },
  } = form;
  useUnsavedChanges(isDirty && !isSubmitSuccessful);
  const { fields, append, remove } = useFieldArray({ control, name: "lines" });
  const customerId = useWatch({ control, name: "customerId" });
  const availableProjects = projects.filter((project) => {
    if (!customerId) return true;
    const cids = (project as any).customerIds as string[] | undefined;
    if (cids && cids.length > 0) return cids.includes(customerId);
    return !project.customerId || project.customerId === customerId;
  });

  async function save(values: DeliveryNoteInput, intent: "draft" | "post") {
    setServerError("");
    const result = await saveDeliveryNoteAction(
      businessId,
      deliveryId ?? null,
      values,
      intent,
    );
    if (result.fieldErrors) {
      applyServerFieldErrors(setError, result.fieldErrors);
    }
    if (result.error) setServerError(result.error);
  }

  function selectItem(index: number, id: string) {
    const item = items.find((entry) => entry.id === id);
    if (item) setValue(`lines.${index}.description`, item.name, { shouldDirty: true, shouldTouch: true });
  }

  return (
    <form className="space-y-7 max-w-none" noValidate>
      {serverError && (
        <FormError message={serverError} />
      )}

      <section className="border-b border-border pb-7">
        <h2 className="text-base font-semibold">Delivery details</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Posting reduces stock and records Cost of Sales. It does not create Accounts
          Receivable.
        </p>
        <div className="mt-5 grid gap-5 md:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="customerId">Customer</Label>
            <Controller
              control={control}
              name="customerId"
              render={({ field }) => (
                <Combobox ref={field.ref}
                  id="customerId"
                  options={customers.map((customer) => ({ value: customer.id, label: customer.name }))}
                  value={field.value ?? ""}
                  onValueChange={field.onChange}
                  allowClear
                  clearLabel="No customer"
                  placeholder="Choose a customer…"
                  searchPlaceholder="Search customers…"
                  emptyText="No customers found."
                />
              )}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="date">Delivery date</Label>
            <Input id="date" type="date" {...register("date")} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="locationId">Location</Label>
            <Controller
              control={control}
              name="locationId"
              render={({ field }) => (
                <Combobox ref={field.ref}
                  id="locationId"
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
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="salesInvoiceId">
              Sales Invoice <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Controller
              control={control}
              name="salesInvoiceId"
              render={({ field }) => (
                <Combobox ref={field.ref}
                  id="salesInvoiceId"
                  options={invoices
                    .filter((invoice) => !customerId || invoice.customerId === customerId)
                    .map((invoice) => ({ value: invoice.id, label: invoice.number }))}
                  value={field.value ?? ""}
                  onValueChange={field.onChange}
                  allowClear
                  clearLabel="No linked invoice"
                  placeholder="No linked invoice"
                  searchPlaceholder="Search invoices…"
                  emptyText="No sales invoices found."
                />
              )}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="projectId">
              Project <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Controller
              control={control}
              name="projectId"
              render={({ field }) => (
                <Combobox ref={field.ref}
                  id="projectId"
                  options={availableProjects.map((project) => ({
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
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="reference">
              Reference <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Input id="reference" {...register("reference")} />
          </div>
          <div className="space-y-1.5 md:col-span-3">
            <Label htmlFor="notes">
              Notes <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Textarea id="notes" rows={2} placeholder="Delivery notes and transport instructions..." {...register("notes")} />
          </div>
        </div>
      </section>

      <section>
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Items delivered</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Available stock is validated inside the posting transaction.
            </p>
          </div>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setShowProjects((value) => !value)}
            >
              <Columns3 className="size-4" />
              {showProjects ? "Hide line Projects" : "Show Project per line"}
            </Button>
            <Button press
              type="button"
              variant="secondary"
              size="sm"
              onClick={() =>
                append({
                  itemId: "",
                  description: "",
                  quantity: "1",
                  projectId: "",
                  salesInvoiceLineId: "",
                })
              }
            >
              <Plus className="size-4" /> Add line
            </Button>
          </div>
        </div>
        <div className="overflow-x-auto rounded-lg border border-border bg-surface-raised">
          <table className="data-table w-full">
            <thead>
              <tr>
                <th className="w-64">Inventory Item</th>
                <th>Description</th>
                <th className="w-32 text-right!">Quantity</th>
                {showProjects && <th className="w-52">Project override</th>}
                <th className="w-12"><span className="sr-only">Remove</span></th>
              </tr>
            </thead>
            <tbody>
              {fields.map((field, index) => (
                <tr key={field.id} className="hover:bg-transparent!">
                  <td>
                    <Controller
                      control={control}
                      name={`lines.${index}.itemId`}
                      render={({ field: itemField }) => (
                        <Combobox
                          size="sm"
                          ariaLabel={`Line ${index + 1} item`}
                          options={items.map((item) => ({
                            value: item.id,
                            label: `${item.sku ? `${item.sku} — ` : ""}${item.name}`,
                          }))}
                          value={itemField.value ?? ""}
                          onValueChange={(next) => {
                            itemField.onChange(next);
                            selectItem(index, next);
                          }}
                          allowClear
                          clearLabel="Clear item"
                          placeholder="Choose item…"
                          searchPlaceholder="Search items…"
                          emptyText="No items found."
                        />
                      )}
                    />
                    <input type="hidden" {...register(`lines.${index}.salesInvoiceLineId`)} />
                  </td>
                  <td><Input aria-label={`Line ${index + 1} description`} {...register(`lines.${index}.description`)} /></td>
                  <td>
                    <Input
                      aria-label={`Line ${index + 1} quantity`}
                      type="number"
                      min="0.0001"
                      step="0.0001"
                      className="money text-right"
                      {...register(`lines.${index}.quantity`)}
                    />
                  </td>
                  {showProjects && (
                    <td>
                      <Controller
                        control={control}
                        name={`lines.${index}.projectId`}
                        render={({ field: projField }) => (
                          <Combobox
                            size="sm"
                            ariaLabel={`Line ${index + 1} project`}
                            options={availableProjects.map((project) => ({
                              value: project.id,
                              label: `${project.code} — ${project.name}`,
                            }))}
                            value={projField.value ?? ""}
                            onValueChange={projField.onChange}
                            allowClear
                            clearLabel="Use document Project"
                            placeholder="Use document Project"
                            searchPlaceholder="Search projects…"
                            emptyText="No projects found."
                          />
                        )}
                      />
                    </td>
                  )}
                  <td>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      disabled={fields.length === 1}
                      title={fields.length === 1 ? "A delivery needs at least one line" : undefined}
                      onClick={() => remove(index)}
                    >
                      <Trash2 className="size-4 text-muted-foreground" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="sticky bottom-0 z-20 -mx-4 flex justify-between border-t border-border bg-surface/95 px-4 py-3 backdrop-blur-sm sm:mx-0 sm:rounded-t-lg sm:border-x">
        <Button press asChild variant="ghost">
          <Link href={deliveryId ? `/b/${businessId}/sales/delivery-notes/${deliveryId}` : `/b/${businessId}/sales/delivery-notes`}>
            Cancel
          </Link>
        </Button>
        {status === "posted" ? (
          <Button permission={["save", "post"]} type="button" disabled={isSubmitting} onClick={handleSubmit((values) => save(values, "post"), focusFirstInvalidField)}>
            {isSubmitting && <LoaderCircle className="size-4 animate-spin" />}
            Update Posted Delivery
          </Button>
        ) : (
          <div className="flex gap-2">
            <Button press permission={"save"} type="button" variant="secondary" disabled={isSubmitting} onClick={handleSubmit((values) => save(values, "draft"), focusFirstInvalidField)}>
              Save Draft
            </Button>
            <Button permission={["save", "post"]} type="button" disabled={isSubmitting} onClick={handleSubmit((values) => save(values, "post"), focusFirstInvalidField)}>
              {isSubmitting && <LoaderCircle className="size-4 animate-spin" />}
              Post Delivery
            </Button>
          </div>
        )}
      </div>
    </form>
  );
}

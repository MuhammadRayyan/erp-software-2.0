"use client";

import { DocumentFormFooter } from "@/components/document-form-footer";
import { FormError } from "@/components/form-error";

import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Columns3, Plus, Trash2 } from "lucide-react";
import { Controller, useFieldArray, useForm, useWatch } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { FormRevealField } from "@/components/ui/reveal-field";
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
          Reduces stock and records cost of sales. Doesn&apos;t affect what the customer owes.
        </p>
        <div className="mt-5 grid gap-5 md:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="customerId" required>Customer</Label>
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
            <Label htmlFor="date" required>Delivery date</Label>
            <Input id="date" type="date" {...register("date")} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="locationId" required>Location</Label>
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
          <FormRevealField className="col-span-full" control={control} setValue={setValue} names={["salesInvoiceId"]} label="Sales invoice" contentClassName={FIELD_WIDTH.md}>
            <Controller
              control={control}
              name="salesInvoiceId"
              render={({ field }) => (
                <Combobox ref={field.ref}
                  id="salesInvoiceId"
                  ariaLabel="Sales invoice"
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
          </FormRevealField>
          <FormRevealField className="col-span-full" control={control} setValue={setValue} names={["projectId"]} label="Project" contentClassName={FIELD_WIDTH.md}>
            <Controller
              control={control}
              name="projectId"
              render={({ field }) => (
                <Combobox ref={field.ref}
                  id="projectId"
                  ariaLabel="Project"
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
          </FormRevealField>
          <FormRevealField className="col-span-full" control={control} setValue={setValue} names={["reference"]} label="Customer PO no." contentClassName={FIELD_WIDTH.md}>
            <Input id="reference" aria-label="Customer PO no." {...register("reference")} />
          </FormRevealField>
          <div className="max-w-3xl space-y-1.5 md:col-span-3">
            <Label htmlFor="notes">
              Notes
            </Label>
            <Textarea id="notes" rows={2} {...register("notes")} />
          </div>
        </div>
      </section>

      <section>
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <h2 className="text-base font-semibold">Items delivered</h2>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setShowProjects((value) => !value)}
            >
              <Columns3 className="size-4" />
              {showProjects ? "Hide line projects" : "Show project per line"}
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
                <th className="w-64">Inventory item</th>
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
                            clearLabel="Use document project"
                            placeholder="Use document project"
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

      <DocumentFormFooter cancelHref={deliveryId ? `/b/${businessId}/sales/delivery-notes/${deliveryId}` : `/b/${businessId}/sales/delivery-notes`}>
        {status === "posted" ? (
          <Button permission={["save", "post"]} type="button" loading={isSubmitting} onClick={handleSubmit((values) => save(values, "post"), focusFirstInvalidField)}>
            Update posted delivery
          </Button>
        ) : (
          <div className="flex gap-2">
            <Button press permission={"save"} type="button" variant="secondary" disabled={isSubmitting} onClick={handleSubmit((values) => save(values, "draft"), focusFirstInvalidField)}>
              Save draft
            </Button>
            <Button permission={["save", "post"]} type="button" loading={isSubmitting} onClick={handleSubmit((values) => save(values, "post"), focusFirstInvalidField)}>
              Post delivery
            </Button>
          </div>
        )}
      </DocumentFormFooter>
    </form>
  );
}

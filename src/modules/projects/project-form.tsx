"use client";
import { useRouter } from "next/navigation";
import { FormError } from "@/components/form-error";

import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useSaveForm } from "@/hooks/use-save-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { FormRevealField } from "@/components/ui/reveal-field";
import { Textarea } from "@/components/ui/textarea";
import { createProjectAction, updateProjectAction } from "./actions";
import { projectInputSchema, type ProjectInput } from "./project-input";
import { DocumentFormFooter } from "@/components/document-form-footer";
import { FormSelect } from "@/components/ui/select";
import { requestGuardedNavigation, useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorId, fieldErrorProps, applyServerFieldErrors, focusFirstInvalidField } from "@/lib/form-errors";

const PROJECT_STATUS_OPTIONS = [
  { value: "draft", label: "Draft" },
  { value: "active", label: "Active" },
  { value: "on_hold", label: "On hold" },
  { value: "completed", label: "Completed" },
  { value: "cancelled", label: "Cancelled" },
];

type CustomerOption = { id: string; name: string };

export function ProjectForm({ businessId, projectId, customers, initial }: { businessId: string; projectId?: string; customers: CustomerOption[]; initial: ProjectInput }) {
  const router = useRouter();
  const [serverError, setServerError] = useState("");
  const form = useSaveForm<ProjectInput>({ resolver: zodResolver(projectInputSchema), defaultValues: initial });
  const { register, control, handleSubmit, setError, setValue, formState: { errors, isSubmitting, isDirty, isSubmitSuccessful } } = form;
  useUnsavedChanges(isDirty && !isSubmitSuccessful);
  const cancelHref = projectId ? `/b/${businessId}/projects/${projectId}` : `/b/${businessId}/projects`;

  async function save(values: ProjectInput) {
    setServerError("");
    const result = projectId
      ? await updateProjectAction(businessId, projectId, values)
      : await createProjectAction(businessId, values);
    if (result.fieldErrors) applyServerFieldErrors(setError, result.fieldErrors);
    if (result.error) setServerError(result.error);
  }

  return <form className="space-y-7 max-w-4xl" noValidate onSubmit={handleSubmit(save, focusFirstInvalidField)}>
    {serverError && <FormError message={serverError} />}
    <section className="border-b border-border pb-7">
      <h2 className="text-base font-semibold">Project details</h2>
      <div className="mt-5 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
        <div className="space-y-1.5 lg:col-span-2"><Label htmlFor="name" required>Project name</Label><Input id="name" autoFocus {...register("name")} {...fieldErrorProps("name", errors.name)} /><FieldError name="name" message={errors.name?.message} /></div>
        <div className="space-y-1.5"><Label htmlFor="code">Project code <span className="font-normal text-muted-foreground">(automatic if blank)</span></Label><Input id="code" className="tabular" {...register("code")} {...fieldErrorProps("code", errors.code)} /><FieldError name="code" message={errors.code?.message} /></div>
        <div className="space-y-1.5"><Label htmlFor="customerId">Customer</Label><FormSelect searchable control={control} name="customerId" id="customerId" ariaLabel="Customer" ariaDescribedBy={errors.customerId ? fieldErrorId("customerId") : undefined} options={[{ value: "", label: "No customer" }, ...customers.map((customer) => ({ value: customer.id, label: customer.name }))]} /><FieldError name="customerId" message={errors.customerId?.message} /></div>
        <div className="space-y-1.5"><Label htmlFor="status" required>Status</Label><FormSelect control={control} name="status" id="status" ariaLabel="Status" options={PROJECT_STATUS_OPTIONS} /></div>
        <div className="space-y-1.5"><Label htmlFor="startDate">Start date</Label><Input id="startDate" type="date" {...register("startDate")} {...fieldErrorProps("startDate", errors.startDate)} /><FieldError name="startDate" message={errors.startDate?.message} /></div>
        <div className="space-y-1.5"><Label htmlFor="targetEndDate">Target end date</Label><Input id="targetEndDate" type="date" {...register("targetEndDate")} {...fieldErrorProps("targetEndDate", errors.targetEndDate)} /><FieldError name="targetEndDate" message={errors.targetEndDate?.message} /></div>
      </div>
      <div className="mt-5 space-y-4">
        <FormRevealField control={control} setValue={setValue} names={["actualEndDate"]} label="Actual end date" contentClassName={FIELD_WIDTH.sm}>
          <Input id="actualEndDate" aria-label="Actual end date" type="date" {...register("actualEndDate")} {...fieldErrorProps("actualEndDate", errors.actualEndDate)} /><FieldError name="actualEndDate" message={errors.actualEndDate?.message} />
        </FormRevealField>
        <FormRevealField control={control} setValue={setValue} names={["managerName"]} label="Project manager / contact" contentClassName={FIELD_WIDTH.md}>
          <Input id="managerName" aria-label="Project manager / contact" {...register("managerName")} />
        </FormRevealField>
        <FormRevealField control={control} setValue={setValue} names={["description"]} label="Description" contentClassName={FIELD_WIDTH.lg}>
          <Textarea id="description" aria-label="Description" rows={4} {...register("description")} />
        </FormRevealField>
      </div>
    </section>
    <section className="border-b border-border pb-7">
      <h2 className="text-base font-semibold">Budget</h2>
      <div className="mt-5 grid max-w-2xl gap-5 sm:grid-cols-2">
        <div className="space-y-1.5"><Label htmlFor="budgetRevenue">Revenue budget</Label><Input id="budgetRevenue" inputMode="decimal" className="money text-right" {...register("budgetRevenue")} {...fieldErrorProps("budgetRevenue", errors.budgetRevenue)} /><FieldError name="budgetRevenue" message={errors.budgetRevenue?.message} /></div>
        <div className="space-y-1.5"><Label htmlFor="budgetCost">Cost budget</Label><Input id="budgetCost" inputMode="decimal" className="money text-right" {...register("budgetCost")} {...fieldErrorProps("budgetCost", errors.budgetCost)} /><FieldError name="budgetCost" message={errors.budgetCost?.message} /></div>
      </div>
    </section>
    <DocumentFormFooter onCancel={() => requestGuardedNavigation(cancelHref, () => router.push(cancelHref))}>
      <Button permission={"save"} type="submit" loading={isSubmitting}>{projectId ? "Save changes" : "Create project"}</Button>
    </DocumentFormFooter>
    </form>;
}

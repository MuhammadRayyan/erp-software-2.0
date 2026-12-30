"use client";

import { useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Controller, useFieldArray, useWatch } from "react-hook-form";
import { DetourLink } from "@/components/detour-link";
import { DocumentFormFooter } from "@/components/document-form-footer";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { Combobox } from "@/components/ui/combobox";
import { FieldError } from "@/components/ui/field-error";
import { FIELD_WIDTH, FormField } from "@/components/ui/form-field";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormRevealField, RevealField } from "@/components/ui/reveal-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { FormSelect } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { formatMoney } from "@/core/format";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { useSaveForm } from "@/hooks/use-save-form";
import { useOpenSaved } from "@/hooks/use-way-back";
import { recordNotice } from "@/lib/saved-notice";
import { actionErrorMessage, saveAnswer } from "@/lib/action-result";
import { applyServerFieldErrors, fieldErrorProps, focusFirstInvalidField } from "@/lib/form-errors";
import { toast } from "@/lib/toast";
import { buildInitialCustomFieldValues, firstMissingRequiredCustomField, haveCustomFieldValuesChanged } from "@/modules/custom-fields/custom-field-display";
import { CustomFieldInputs, type CustomFieldInputDefinition } from "@/modules/custom-fields/custom-field-inputs";
import { createDepartmentAction, saveEmployeeAction } from "../actions/payroll-actions";
import { comesUnderPensionLaw, nationalityOptions } from "../nationality";
import { EMPLOYEE_DOCUMENT_LABELS, EMPLOYEE_DOCUMENT_TYPES, PAY_METHOD_LABELS, PAY_METHODS, type EmployeeDocumentType, type PayMethod } from "../payroll-input";
import { periodLabel } from "../payroll-periods";
import { amountOf, readAmount } from "./money-text";

export type EmployeeFormValues = {
  /** Of an existing employee (`recordVersion`). */
  version?: string;
  name: string;
  code: string;
  designation: string;
  nationality: string;
  dateOfBirth: string;
  departmentId: string;
  joiningDate: string;
  leavingDate: string;
  email: string;
  phone: string;
  address: string;
  payMethod: PayMethod;
  molPersonId: string;
  bankRoutingCode: string;
  iban: string;
  gratuityEligible: boolean;
  /** Days, as typed. */
  annualLeaveDays: string;
  notes: string;
  /** Not a field: the leaving date says who left. Kept as it is. */
  isActive: boolean;
  /** Amounts as typed. */
  payItems: { itemId: string; amount: string }[];
  documents: { type: EmployeeDocumentType; number: string; expiryDate: string }[];
};

type Item = { id: string; name: string; type: "earnings" | "deduction" };

export function EmployeeForm({ businessId, employeeId, initial, departments: initialDepartments, items, salaries = [], currency, minorUnit, customFields = [], customFieldValues }: {
  businessId: string;
  employeeId?: string;
  initial: EmployeeFormValues;
  departments: { value: string; label: string }[];
  items: Item[];
  /** Of an existing employee: the one of now and the next one; `from`: the month it starts, while that is still to come. */
  salaries?: { monthlyMinor: number; from: string | null }[];
  currency: string;
  minorUnit: number;
  customFields?: CustomFieldInputDefinition[];
  customFieldValues?: Record<string, string>;
}) {
  const openSaved = useOpenSaved();
  const [serverError, setServerError] = useState("");
  const [departments, setDepartments] = useState(initialDepartments);
  const initialCustom = useMemo(() => buildInitialCustomFieldValues(customFields, customFieldValues), [customFields, customFieldValues]);
  const [custom, setCustom] = useState(initialCustom);
  const form = useSaveForm<EmployeeFormValues>({ defaultValues: initial }, {
    beside: { dirty: haveCustomFieldValuesChanged(initialCustom, custom), values: custom, restore: (values) => setCustom(values as Record<string, string>) },
  });
  const { register, control, handleSubmit, setValue, setError, formState: { errors, isSubmitting } } = form;
  const pay = useFieldArray({ control, name: "payItems" });
  const documents = useFieldArray({ control, name: "documents" });
  const [showDocuments, setShowDocuments] = useState(initial.documents.length > 0);
  const payItems = useWatch({ control, name: "payItems" });
  const payMethod = useWatch({ control, name: "payMethod" });
  const gratuityEligible = useWatch({ control, name: "gratuityEligible" });
  const isPension = comesUnderPensionLaw(useWatch({ control, name: "nationality" }));
  /** Choosing says whether there is gratuity, until the box is ticked otherwise. */
  const chooseNationality = (nationality: string) => {
    const [was, is] = [comesUnderPensionLaw(form.getValues("nationality")), comesUnderPensionLaw(nationality)];
    setValue("nationality", nationality, { shouldDirty: true });
    if (was !== is) setValue("gratuityEligible", !is, { shouldDirty: true });
  };

  const itemOf = new Map(items.map((item) => [item.id, item]));
  const sum = (type: Item["type"]) => payItems.reduce((total, row) => (itemOf.get(row.itemId)?.type === type ? total + amountOf(row.amount, minorUnit) : total), 0);
  const earnings = sum("earnings");
  const deductions = sum("deduction");
  const cancelHref = `/b/${businessId}/payroll/employees${employeeId ? `/${employeeId}` : ""}`;

  async function addDepartment(name: string) {
    const result = await saveAnswer(createDepartmentAction(businessId, name));
    if (result.error) return void toast.error(result.error);
    setDepartments((current) => [...current, { value: result.id!, label: name.trim() }].sort((a, b) => a.label.localeCompare(b.label)));
    setValue("departmentId", result.id!, { shouldDirty: true });
  }

  async function submit(values: EmployeeFormValues) {
    setServerError("");
    const missing = firstMissingRequiredCustomField(customFields, custom);
    if (missing) return setServerError(`"${missing}" is required.`);
    const unnamed = values.payItems.findIndex((row) => !row.itemId && row.amount.trim());
    if (unnamed >= 0) return setError(`payItems.${unnamed}.itemId`, { message: "Choose an item" }, { shouldFocus: true });
    let input;
    try {
      input = {
        ...values,
        id: employeeId,
        annualLeaveDays: Number(values.annualLeaveDays.trim() || "x"),
        payItems: values.payItems.filter((row) => row.itemId).map((row) => ({ itemId: row.itemId, amountMinor: readAmount(row.amount, minorUnit, itemOf.get(row.itemId)?.name ?? "Amount") })),
        documents: showDocuments ? values.documents : [],
      };
    } catch (error) {
      return setServerError(actionErrorMessage(error, "Check the salary amounts."));
    }
    const result = await saveAnswer(saveEmployeeAction(businessId, input, custom));
    if (result.error) {
      applyServerFieldErrors(setError, result.fieldErrors);
      return setServerError(result.error);
    }
    openSaved({ path: `/b/${businessId}/payroll/employees/${result.id}`, notice: recordNotice("Employee", !employeeId), created: !employeeId && `employee:${result.id}` });
    return true;
  }

  return (
    <form
      onSubmit={handleSubmit(submit, focusFirstInvalidField)}
      className="max-w-4xl space-y-7"
      noValidate
    >
      <UnfinishedBanner unfinished={form.unfinished} />
      <FormError message={serverError} />

      <section className="border-b border-border pb-7">
        <h2 className="text-base font-semibold">Details</h2>
        <div className="mt-5 grid gap-5 sm:grid-cols-2">
          <FormField label="Name" htmlFor="name" required error={errors.name?.message}>
            <Input id="name" {...register("name", { validate: (value) => value.trim().length > 1 || "Enter the employee's name" })} {...fieldErrorProps("name", errors.name)} />
          </FormField>
          <FormField label="Employee ID" htmlFor="code" info={employeeId ? undefined : "Leave it empty to number it automatically."} error={errors.code?.message}>
            <Input id="code" {...register("code")} {...fieldErrorProps("code", errors.code)} />
          </FormField>
          <FormField label="Designation" htmlFor="designation" error={errors.designation?.message}>
            <Input id="designation" {...register("designation")} {...fieldErrorProps("designation", errors.designation)} />
          </FormField>
          <FormField label="Department" htmlFor="departmentId">
            <Controller control={control} name="departmentId" render={({ field }) => (
              <Combobox
                ref={field.ref}
                id="departmentId"
                options={departments}
                value={field.value}
                onValueChange={field.onChange}
                placeholder="None"
                allowClear
                clearLabel="None"
                searchable
                searchPlaceholder="Search or type a new one…"
                emptyText="Not in the list."
                createAction={{ label: "New department", requiresQuery: true, onTrigger: (query) => { if (query.trim()) void addDepartment(query); } }}
              />
            )} />
          </FormField>
          <FormField label="Joining date" htmlFor="joiningDate" error={errors.joiningDate?.message}>
            <Input id="joiningDate" type="date" className={FIELD_WIDTH.sm} {...register("joiningDate")} {...fieldErrorProps("joiningDate", errors.joiningDate)} />
          </FormField>
          <FormField label="Nationality" htmlFor="nationality" hint={isPension && !gratuityEligible ? "Comes under the pension law. Tick gratuity below if you pay it." : undefined} error={errors.nationality?.message}>
            <Controller control={control} name="nationality" render={({ field }) => (
              <Combobox
                ref={field.ref}
                id="nationality"
                options={nationalityOptions(field.value)}
                value={field.value}
                onValueChange={chooseNationality}
                placeholder="None"
                allowClear
                clearLabel="None"
                searchable
                emptyText="Not in the list."
                createAction={{ label: "Use", requiresQuery: true, onTrigger: (query) => { if (query.trim()) chooseNationality(query.trim().slice(0, 80)); } }}
              />
            )} />
          </FormField>
          <FormField label="Phone" htmlFor="phone" error={errors.phone?.message}>
            <Input id="phone" type="tel" {...register("phone")} {...fieldErrorProps("phone", errors.phone)} />
          </FormField>
          <FormField label="Email" htmlFor="email" error={errors.email?.message}>
            <Input id="email" type="email" {...register("email")} {...fieldErrorProps("email", errors.email)} />
          </FormField>
        </div>
      </section>

      {employeeId && (
        <section className="border-b border-border pb-7">
          <h2 className="text-base font-semibold">Monthly salary</h2>
          <p className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            {salaries.map(({ monthlyMinor, from }) => <span key={from ?? ""}><span className="money font-medium">{formatMoney(monthlyMinor, currency, minorUnit)}</span>{from && ` from ${periodLabel(from)}`}</span>)}
            {!salaries.length && "No salary set"}
            <DetourLink back="resume" href={`/b/${businessId}/payroll/employees/${employeeId}?tab=salary`} className="text-primary hover:underline">{salaries.length ? "Change salary" : "Set salary"}</DetourLink>
          </p>
        </section>
      )}

      {!employeeId && (
        <section className="border-b border-border pb-7">
          <h2 className="text-base font-semibold">Monthly salary</h2>
          <div className="mt-5 max-w-xl">
            <table className="line-item-table w-full">
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="col-numeric w-40 text-right!">Amount ({currency})</th>
                  <th className="w-10"><span className="sr-only">Remove</span></th>
                </tr>
              </thead>
              <tbody>
                {pay.fields.map((row, index) => (
                  <tr key={row.id}>
                    <td>
                      <FormSelect
                        control={control}
                        name={`payItems.${index}.itemId`}
                        ariaLabel="Salary item"
                        size="sm"
                        options={items
                          .filter((item) => item.id === payItems[index]?.itemId || !payItems.some((other) => other.itemId === item.id))
                          .map((item) => ({ value: item.id, label: item.name, ...(item.type === "deduction" ? { badge: "Deduction" } : {}) }))}
                      />
                    </td>
                    <td>
                      <Input aria-label={`Amount, ${itemOf.get(payItems[index]?.itemId)?.name ?? "item"}`} inputMode="decimal" className="money h-8 text-right" {...register(`payItems.${index}.amount`)} />
                    </td>
                    <td className="text-center align-middle">
                      <Button type="button" variant="ghost" size="sm" className="size-7 p-0 text-muted-foreground hover:bg-danger/10 hover:text-danger" aria-label="Remove item" onClick={() => pay.remove(index)}>
                        <Trash2 className="size-3.5" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <FieldError name="payItems" message={errors.payItems?.message ?? errors.payItems?.root?.message ?? (Array.isArray(errors.payItems) ? errors.payItems.find((row) => row?.itemId)?.itemId?.message : undefined)} />
            <div className="mt-3 flex items-start justify-between gap-4">
              <Button press type="button" variant="secondary" size="sm" onClick={() => pay.append({ itemId: "", amount: "" })}>
                <Plus className="size-3.5" /> Add item
              </Button>
              <dl className="space-y-1 pr-12 text-right text-sm">
                {deductions > 0 && <div className="flex justify-end gap-4 text-muted-foreground"><dt>Deductions</dt><dd className="money">-{formatMoney(deductions, currency, minorUnit)}</dd></div>}
                <div className="flex justify-end gap-4 font-semibold"><dt>Total</dt><dd className="money">{formatMoney(earnings - deductions, currency, minorUnit)}</dd></div>
              </dl>
            </div>
          </div>
        </section>
      )}

      <section className="border-b border-border pb-7">
        <h2 className="text-base font-semibold">Payment</h2>
        <div className="mt-5 grid gap-5 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <div className="flex items-center gap-1.5">
              <Label>Paid by</Label>
              <InfoTip label="About how salaries are paid">Employees paid by WPS go into the salary file for the bank.</InfoTip>
            </div>
            <Controller control={control} name="payMethod" render={({ field }) => (
              <SegmentedControl ariaLabel="Paid by" value={field.value} onValueChange={field.onChange} options={PAY_METHODS.map((value) => ({ value, label: PAY_METHOD_LABELS[value] }))} />
            )} />
          </div>
          {payMethod !== "cash" && (
            <FormField label="IBAN" htmlFor="iban" error={errors.iban?.message}>
              <Input id="iban" className="tabular" {...register("iban")} {...fieldErrorProps("iban", errors.iban)} />
            </FormField>
          )}
          {payMethod === "wps" && (
            <>
              <FormField label="Bank routing code" htmlFor="bankRoutingCode" info={<>The 9-digit code of the employee&apos;s bank or exchange house.</>} error={errors.bankRoutingCode?.message}>
                <Input id="bankRoutingCode" inputMode="numeric" className="tabular" {...register("bankRoutingCode")} {...fieldErrorProps("bankRoutingCode", errors.bankRoutingCode)} />
              </FormField>
              <FormField label="MOHRE person ID" htmlFor="molPersonId" info="The 14-digit number on the labour card." error={errors.molPersonId?.message}>
                <Input id="molPersonId" inputMode="numeric" className="tabular" {...register("molPersonId")} {...fieldErrorProps("molPersonId", errors.molPersonId)} />
              </FormField>
            </>
          )}
        </div>
      </section>

      <section className="border-b border-border pb-7">
        <h2 className="text-base font-semibold">Additional options</h2>
        <div className="mt-5 space-y-5">
          <RevealField label="Emirates ID, visa and other documents" checked={showDocuments} onCheckedChange={(next) => {
            setShowDocuments(next);
            if (next && documents.fields.length === 0) documents.append({ type: "emirates_id", number: "", expiryDate: "" });
            if (!next) setValue("documents", [], { shouldDirty: true });
          }}>
            <div className="max-w-2xl">
              <div className="relative overflow-x-auto">
              <table className="line-item-table w-full min-w-xl">
                <thead>
                  <tr><th className="w-48">Document</th><th>Number</th><th className="w-44">Expires</th><th className="w-10"><span className="sr-only">Remove</span></th></tr>
                </thead>
                <tbody>
                  {documents.fields.map((row, index) => (
                    <tr key={row.id}>
                      <td><FormSelect control={control} name={`documents.${index}.type`} ariaLabel="Document" size="sm" options={EMPLOYEE_DOCUMENT_TYPES.map((value) => ({ value, label: EMPLOYEE_DOCUMENT_LABELS[value] }))} /></td>
                      <td><Input aria-label="Document number" className="tabular h-8" {...register(`documents.${index}.number`)} /></td>
                      <td><Input aria-label="Expiry date" type="date" className="h-8" {...register(`documents.${index}.expiryDate`)} /></td>
                      <td className="text-center align-middle">
                        <Button type="button" variant="ghost" size="sm" className="size-7 p-0 text-muted-foreground hover:bg-danger/10 hover:text-danger" aria-label="Remove document" onClick={() => documents.remove(index)}><Trash2 className="size-3.5" /></Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
              <Button press type="button" variant="secondary" size="sm" className="mt-3" onClick={() => {
                const used = new Set(form.getValues("documents").map((row) => row.type));
                documents.append({ type: EMPLOYEE_DOCUMENT_TYPES.find((type) => !used.has(type)) ?? "other", number: "", expiryDate: "" });
              }}><Plus className="size-3.5" /> Add document</Button>
            </div>
          </RevealField>
          <FormRevealField control={control} setValue={setValue} names={["dateOfBirth"]} label="Date of birth" contentClassName={FIELD_WIDTH.sm}>
            <Input id="dateOfBirth" type="date" aria-label="Date of birth" {...register("dateOfBirth")} {...fieldErrorProps("dateOfBirth", errors.dateOfBirth)} />
          </FormRevealField>
          <FormRevealField control={control} setValue={setValue} names={["address"]} label="Address" contentClassName={FIELD_WIDTH.lg}>
            <Textarea id="address" aria-label="Address" rows={2} {...register("address")} />
          </FormRevealField>
          <FormRevealField control={control} setValue={setValue} names={["leavingDate"]} label="Leaving date" contentClassName={FIELD_WIDTH.sm}>
            <Input id="leavingDate" type="date" aria-label="Leaving date" {...register("leavingDate")} {...fieldErrorProps("leavingDate", errors.leavingDate)} />
            <FieldError name="leavingDate" message={errors.leavingDate?.message} />
          </FormRevealField>
          <FormRevealField control={control} setValue={setValue} names={["notes"]} label="Notes" contentClassName={FIELD_WIDTH.lg}>
            <Textarea id="notes" aria-label="Notes" rows={3} {...register("notes")} />
          </FormRevealField>
          <FormField label="Annual leave, days a year" htmlFor="annualLeaveDays" className={FIELD_WIDTH.sm} info="30 calendar days is the least the law gives." error={errors.annualLeaveDays?.message}>
            <Input id="annualLeaveDays" inputMode="numeric" className="tabular" {...register("annualLeaveDays", { validate: (value) => /^\d{1,3}$/.test(value.trim()) || "Enter the days a year" })} {...fieldErrorProps("annualLeaveDays", errors.annualLeaveDays)} />
          </FormField>
          <div className="flex items-center gap-1.5">
            <Controller control={control} name="gratuityEligible" render={({ field }) => <CheckboxField checked={field.value} onCheckedChange={(value) => field.onChange(value === true)} label="Gets end-of-service gratuity" />} />
            <InfoTip label="About end-of-service gratuity">Untick it for UAE and GCC nationals, who come under pension law, and for staff in a savings scheme.</InfoTip>
          </div>
        </div>
      </section>

      {customFields.length > 0 && (
        <section className="border-b border-border pb-7">
          <h2 className="text-base font-semibold">Custom fields</h2>
          <CustomFieldInputs
            definitions={customFields}
            values={custom}
            onChange={(definitionId, value) => setCustom((current) => ({ ...current, [definitionId]: value }))}
            className="mt-5 grid gap-5 sm:grid-cols-2"
            checkboxClassName="size-4 rounded-[4px] border-border-strong accent-primary"
          />
        </section>
      )}

      <DocumentFormFooter cancelHref={cancelHref}>
        <Button permission="save" type="submit" loading={isSubmitting}>{employeeId ? "Save changes" : "Save employee"}</Button>
      </DocumentFormFooter>
    </form>
  );
}

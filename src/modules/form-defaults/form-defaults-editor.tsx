"use client";

import { CHANGES_SAVED } from "@/lib/saved-notice";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { useActionPermission } from "@/components/permissions-provider";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { FormField } from "@/components/ui/form-field";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SaveBar } from "@/components/ui/save-bar";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { saveFormDefaultsAction } from "@/modules/form-defaults/actions";
import type { FormDefaultValues, FormType } from "@/modules/form-defaults/form-defaults-service";
import { FORM_DEFAULT_FIELDS } from "@/modules/form-defaults/form-default-fields";

export interface FormDefaultsOptions {
  taxCodes: ComboboxOption[];
  accounts: ComboboxOption[];
  paymentTerms: ComboboxOption[];
}

/** Older defaults stored a number of days; shown as its own choice until a payment term is picked. */
const LEGACY_DAYS = "__days";

/**
 * What a new document of one type starts with. Shows only the defaults that
 * document's form reads (see FORM_DEFAULT_FIELDS); everything can still be
 * changed on the document itself.
 */
export function FormDefaultsEditor({
  businessId,
  formType,
  initial,
  options,
}: {
  businessId: string;
  formType: FormType;
  initial: FormDefaultValues;
  options: FormDefaultsOptions;
}) {
  const router = useRouter();
  const canEdit = useActionPermission("edit");
  const fields = FORM_DEFAULT_FIELDS[formType];
  const legacyDays = initial.defaultPaymentTermId ? undefined : initial.defaultPaymentTermsDays;
  const initialValues = {
    amountsIncludeTax: initial.amountsIncludeTax ?? true,
    defaultTaxCodeId: initial.defaultTaxCodeId ?? "",
    defaultAccountId: (fields.account === "expense" ? initial.defaultExpenseAccountId : initial.defaultSalesAccountId) ?? "",
    paymentTerm: initial.defaultPaymentTermId ?? (legacyDays !== undefined ? LEGACY_DAYS : ""),
    defaultNotes: initial.defaultNotes ?? "",
  };
  const [saved, setSaved] = useState(initialValues);
  const [values, setValues] = useState(initialValues);
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(values) !== JSON.stringify(saved);
  useUnsavedChanges(dirty);
  const set = <K extends keyof typeof initialValues>(key: K) => (value: (typeof initialValues)[K]) =>
    setValues((current) => ({ ...current, [key]: value }));

  const paymentTermOptions: ComboboxOption[] = [
    ...(legacyDays !== undefined ? [{ value: LEGACY_DAYS, label: `${legacyDays} days` }] : []),
    ...options.paymentTerms,
  ];

  const onSave = async () => {
    setSaving(true);
    try {
      const keepLegacy = values.paymentTerm === LEGACY_DAYS;
      const payload: FormDefaultValues = {
        ...initial,
        amountsIncludeTax: values.amountsIncludeTax,
        defaultTaxCodeId: values.defaultTaxCodeId || undefined,
        defaultNotes: values.defaultNotes,
        defaultPaymentTermId: keepLegacy ? undefined : values.paymentTerm || undefined,
        defaultPaymentTermsDays: keepLegacy ? legacyDays : undefined,
      };
      if (fields.account === "sales") payload.defaultSalesAccountId = values.defaultAccountId || undefined;
      if (fields.account === "expense") payload.defaultExpenseAccountId = values.defaultAccountId || undefined;
      const res = await saveFormDefaultsAction(businessId, formType, payload);
      if (res?.error) {
        toast.error(res.error);
        return;
      }
      setSaved(values);
      toast.success(CHANGES_SAVED);
      router.refresh();
    } catch {
      toast.error("Could not save form defaults. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="max-w-xl space-y-5 rounded-lg border border-border bg-surface p-5">
        {fields.prices ? (
          <>
            <div className="flex items-center justify-between gap-4">
              <Label htmlFor="amountsIncludeTax">Amounts include tax</Label>
              <Switch id="amountsIncludeTax" checked={values.amountsIncludeTax} disabled={!canEdit} onCheckedChange={set("amountsIncludeTax")} />
            </div>
            <FormField label="Tax code" htmlFor="defaultTaxCodeId">
              <Combobox
                id="defaultTaxCodeId"
                value={values.defaultTaxCodeId}
                onValueChange={set("defaultTaxCodeId")}
                options={options.taxCodes}
                allowClear
                clearLabel="Automatic"
                placeholder="Automatic"
                disabled={!canEdit}
              />
            </FormField>
          </>
        ) : null}
        {fields.account ? (
          <FormField label={fields.account === "expense" ? "Expense account" : "Sales account"} htmlFor="defaultAccountId">
            <Combobox
              id="defaultAccountId"
              value={values.defaultAccountId}
              onValueChange={set("defaultAccountId")}
              options={options.accounts}
              allowClear
              clearLabel="Automatic"
              placeholder="Automatic"
              disabled={!canEdit}
            />
          </FormField>
        ) : null}
        {fields.paymentTerm ? (
          <FormField label="Payment term" htmlFor="defaultPaymentTerm" info="Used when the customer or supplier has no payment terms of their own.">
            <Combobox
              id="defaultPaymentTerm"
              value={values.paymentTerm}
              onValueChange={set("paymentTerm")}
              options={paymentTermOptions}
              allowClear
              clearLabel="Business default"
              placeholder="Business default"
              searchable={false}
              disabled={!canEdit}
            />
          </FormField>
        ) : null}
        {fields.notes ? (
          <FormField label="Notes" htmlFor="defaultNotes">
            <Textarea id="defaultNotes" value={values.defaultNotes} disabled={!canEdit} onChange={(e) => set("defaultNotes")(e.target.value)} rows={3} />
          </FormField>
        ) : null}
      </div>

      {canEdit ? <SaveBar dirty={dirty} saving={saving} onSave={onSave} onDiscard={() => setValues(saved)} /> : null}
    </div>
  );
}

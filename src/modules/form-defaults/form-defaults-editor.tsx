"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { useActionPermission } from "@/components/permissions-provider";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { SaveBar } from "@/components/ui/save-bar";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { saveFormDefaultsAction } from "@/modules/form-defaults/actions";
import type { FormDefaultValues } from "@/modules/form-defaults/form-defaults-service";
import { InfoTip } from "@/components/ui/info-tip";

function Toggle({
  id,
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div>
        <Label htmlFor={id} className="text-sm font-medium">{label}</Label>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  );
}

/** Forms whose notes and terms are terms sections (Settings → Terms & conditions). */
const SECTION_DOCUMENT_FORMS = ["sales-quote", "sales-order", "sales-invoice", "sales-credit-note", "purchase-quote", "purchase-order", "purchase-invoice", "debit-note"];

export function FormDefaultsEditor({
  businessId,
  formType,
  initial,
}: {
  businessId: string;
  formType: string;
  initial: FormDefaultValues;
}) {
  const router = useRouter();
  const canEdit = useActionPermission("edit");
  const initialValues = {
    amountsIncludeTax: initial.amountsIncludeTax ?? true,
    showDiscounts: initial.showDiscounts ?? false,
    showLineNumber: initial.showLineNumber ?? false,
    showDescription: initial.showDescription ?? true,
    showTaxCode: initial.showTaxCode ?? true,
    // Empty = no default (the business's default payment term applies); 0 = due immediately.
    defaultPaymentTermsDays:
      initial.defaultPaymentTermsDays === undefined || initial.defaultPaymentTermsDays === null ? "" : String(initial.defaultPaymentTermsDays),
    defaultNotes: initial.defaultNotes ?? "",
    defaultTerms: initial.defaultTerms ?? "",
  };
  const [saved, setSaved] = useState(initialValues);
  const [values, setValues] = useState(initialValues);
  const dirty = JSON.stringify(values) !== JSON.stringify(saved);
  useUnsavedChanges(dirty);
  const set = <K extends keyof typeof initialValues>(key: K) => (value: (typeof initialValues)[K]) =>
    setValues((current) => ({ ...current, [key]: value }));
  const { amountsIncludeTax, showDiscounts, showLineNumber, showDescription, showTaxCode, defaultPaymentTermsDays, defaultNotes, defaultTerms } = values;
  const [saving, setSaving] = useState(false);

  const onSave = async () => {
    setSaving(true);
    try {
      const res = await saveFormDefaultsAction(businessId, formType, {
        amountsIncludeTax,
        showDiscounts,
        showLineNumber,
        showDescription,
        showTaxCode,
        defaultPaymentTermsDays: defaultPaymentTermsDays.trim() === "" ? undefined : Math.min(365, Math.max(0, Math.round(Number(defaultPaymentTermsDays)) || 0)),
        defaultNotes,
        defaultTerms,
      });
      if (res?.error) {
        toast.error(res.error);
        return;
      }
      setSaved(values);
      toast.success("Form defaults saved.");
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to save form defaults.");
    } finally {
      setSaving(false);
    }
  };


  return (
    <div className="space-y-6">
      <div className="rounded-lg border border-border bg-surface p-5">
        <h2 className="text-sm font-semibold">Line defaults</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          These toggles pre-set the form when creating a new document of this type. They can still be changed per-document.
        </p>
        <div className="mt-4 space-y-4">
          <Toggle
            id="amountsIncludeTax"
            label="Amounts include tax"
            description="Line prices are entered VAT-inclusive (tax is backed out)."
            checked={amountsIncludeTax}
            disabled={!canEdit}
            onChange={set("amountsIncludeTax")}
          />
          <Toggle
            id="showDiscounts"
            label="Show discount column"
            description="Display a per-line discount input on the form."
            checked={showDiscounts}
            disabled={!canEdit}
            onChange={set("showDiscounts")}
          />
          <Toggle
            id="showLineNumber"
            label="Show line numbers"
            description="Display a sequential line-number column."
            checked={showLineNumber}
            disabled={!canEdit}
            onChange={set("showLineNumber")}
          />
          <Toggle
            id="showDescription"
            label="Show description column"
            description="Display a per-line description input."
            checked={showDescription}
            disabled={!canEdit}
            onChange={set("showDescription")}
          />
          <Toggle
            id="showTaxCode"
            label="Show tax code column"
            description="Display a per-line tax code selector on the document form."
            checked={showTaxCode}
            disabled={!canEdit}
            onChange={set("showTaxCode")}
          />
        </div>
      </div>

      {!["stock-adjustment", "delivery-note", "goods-receipt"].includes(formType) && (
        <div className="rounded-lg border border-border bg-surface p-5">
          <h2 className="text-sm font-semibold">Terms & timing</h2>
          <div className="mt-4 space-y-4">
            <div>
              <div className="flex items-center gap-1.5">
                <Label htmlFor="defaultPaymentTermsDays" className="text-sm font-medium">Default payment terms (days)</Label>
                <InfoTip label="About payment terms">How many days after the document date payment is due, e.g. 30 for Net 30, or 0 for due immediately.</InfoTip>
              </div>
              <Input
                id="defaultPaymentTermsDays"
                type="number"
                min="0"
                max="365"
                value={defaultPaymentTermsDays}
                disabled={!canEdit}
                onChange={(e) => set("defaultPaymentTermsDays")(e.target.value)}
                className="mt-1.5 w-32"
              />
            </div>
          </div>
        </div>
      )}

      {/* Commercial documents take their terms from Settings → Document defaults → Terms & conditions. */}
      {!SECTION_DOCUMENT_FORMS.includes(formType) && <div className="rounded-lg border border-border bg-surface p-5">
        <h2 className="text-sm font-semibold">Document text</h2>
        <div className="mt-4 space-y-4">
          <div>
            <Label htmlFor="defaultNotes" className="text-sm font-medium">Default notes</Label>
            <Textarea
              id="defaultNotes"
              value={defaultNotes}
              disabled={!canEdit}
              onChange={(e) => set("defaultNotes")(e.target.value)}
              rows={3}
              className="mt-1.5"
              placeholder="e.g. Thank you for your business."
            />
          </div>
          <div>
            <Label htmlFor="defaultTerms" className="text-sm font-medium">Default terms</Label>
            <Textarea
              id="defaultTerms"
              value={defaultTerms}
              disabled={!canEdit}
              onChange={(e) => set("defaultTerms")(e.target.value)}
              rows={3}
              className="mt-1.5"
              placeholder="e.g. Payment due within 30 days."
            />
          </div>
        </div>
      </div>}

      {canEdit ? <SaveBar dirty={dirty} saving={saving} onSave={onSave} onDiscard={() => setValues(saved)} /> : null}
    </div>
  );
}

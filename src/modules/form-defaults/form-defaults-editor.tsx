"use client";

import { useState } from "react";
import Link from "@/components/ui/link";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { useActionPermission } from "@/components/permissions-provider";
import { Label } from "@/components/ui/label";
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
      <button
        type="button"
        id={id}
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => !disabled && onChange(!checked)}
        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-transparent transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${checked ? "bg-primary" : "bg-muted"}`}
      >
        <span className={`inline-block size-4 transform rounded-full bg-white shadow transition-transform ${checked ? "translate-x-4" : "translate-x-0.5"}`} />
      </button>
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
  const [amountsIncludeTax, setAmountsIncludeTax] = useState(initial.amountsIncludeTax ?? true);
  const [showDiscounts, setShowDiscounts] = useState(initial.showDiscounts ?? false);
  const [showLineNumber, setShowLineNumber] = useState(initial.showLineNumber ?? false);
  const [showDescription, setShowDescription] = useState(initial.showDescription ?? true);
  const [showTaxCode, setShowTaxCode] = useState(initial.showTaxCode ?? true);
  // Empty = no default (the business's default payment term applies); 0 = due immediately.
  const [defaultPaymentTermsDays, setDefaultPaymentTermsDays] = useState(
    initial.defaultPaymentTermsDays === undefined || initial.defaultPaymentTermsDays === null ? "" : String(initial.defaultPaymentTermsDays),
  );
  const [defaultNotes, setDefaultNotes] = useState(initial.defaultNotes ?? "");
  const [defaultTerms, setDefaultTerms] = useState(initial.defaultTerms ?? "");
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
            onChange={setAmountsIncludeTax}
          />
          <Toggle
            id="showDiscounts"
            label="Show discount column"
            description="Display a per-line discount input on the form."
            checked={showDiscounts}
            disabled={!canEdit}
            onChange={setShowDiscounts}
          />
          <Toggle
            id="showLineNumber"
            label="Show line numbers"
            description="Display a sequential line-number column."
            checked={showLineNumber}
            disabled={!canEdit}
            onChange={setShowLineNumber}
          />
          <Toggle
            id="showDescription"
            label="Show description column"
            description="Display a per-line description input."
            checked={showDescription}
            disabled={!canEdit}
            onChange={setShowDescription}
          />
          <Toggle
            id="showTaxCode"
            label="Show tax code column"
            description="Display a per-line tax code selector on the document form."
            checked={showTaxCode}
            disabled={!canEdit}
            onChange={setShowTaxCode}
          />
        </div>
      </div>

      {!["stock-adjustment", "delivery-note", "goods-receipt"].includes(formType) && (
        <div className="rounded-lg border border-border bg-surface p-5">
          <h2 className="text-sm font-semibold">Terms & Timing</h2>
          <div className="mt-4 space-y-4">
            <div>
              <div className="flex items-center gap-1.5">
                <Label htmlFor="defaultPaymentTermsDays" className="text-sm font-medium">Default payment terms (days)</Label>
                <InfoTip label="About payment terms">How many days after the document date payment is due, e.g. 30 for Net 30, or 0 for due immediately.</InfoTip>
              </div>
              <input
                id="defaultPaymentTermsDays"
                type="number"
                min="0"
                max="365"
                value={defaultPaymentTermsDays}
                disabled={!canEdit}
                onChange={(e) => setDefaultPaymentTermsDays(e.target.value)}
                className="mt-1.5 h-9 w-32 rounded-md border border-border bg-surface px-3 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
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
            <textarea
              id="defaultNotes"
              value={defaultNotes}
              disabled={!canEdit}
              onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setDefaultNotes(e.target.value)}
              rows={3}
              className="mt-1.5 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              placeholder="e.g. Thank you for your business."
            />
          </div>
          <div>
            <Label htmlFor="defaultTerms" className="text-sm font-medium">Default terms</Label>
            <textarea
              id="defaultTerms"
              value={defaultTerms}
              disabled={!canEdit}
              onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setDefaultTerms(e.target.value)}
              rows={3}
              className="mt-1.5 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              placeholder="e.g. Payment due within 30 days."
            />
          </div>
        </div>
      </div>}

      <div className="flex justify-end gap-2">
        <Button press asChild variant="ghost">
          <Link href={`/b/${businessId}/settings/form-defaults`}>Cancel</Link>
        </Button>
        <Button permission="edit" onClick={onSave} disabled={saving}>
          {saving ? "Saving…" : "Save defaults"}
        </Button>
      </div>
    </div>
  );
}

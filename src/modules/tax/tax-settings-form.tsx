"use client";
import { FormError } from "@/components/form-error";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { saveTaxSettingsAction } from "./actions";
import type { TaxSettingsInput } from "./tax-settings-input";
import { emirateLabels, emirates, type Emirate } from "./uae-vat-config";
import { Select } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { validateUaeTrn } from "./trn-validation";
import { Callout } from "@/components/ui/callout";

const EMIRATE_SELECT_OPTIONS = [{ value: "", label: "Choose Emirate" }, ...emirates.map((emirate) => ({ value: emirate, label: emirateLabels[emirate] }))];


export function TaxSettingsForm({ businessId, initial, isAdmin }: { businessId: string; initial: TaxSettingsInput; isAdmin: boolean }) {
  const router = useRouter();
  const [values, setValues] = useState(initial);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  useEffect(() => {
    setValues(initial);
  }, [initial]);

  const isDirty =
    Boolean(values.vatRegistered) !== Boolean(initial.vatRegistered) ||
    (values.trn ?? "") !== (initial.trn ?? "") ||
    (values.defaultSupplyEmirate ?? "") !== (initial.defaultSupplyEmirate ?? "") ||
    (values.vatRegistrationEffectiveDate ?? "") !== (initial.vatRegistrationEffectiveDate ?? "") ||
    (values.vatDeregistrationDate ?? "") !== (initial.vatDeregistrationDate ?? "");
  useUnsavedChanges(isDirty && isAdmin);

  const trnCheck = validateUaeTrn(values.trn);
  async function save() {
    setPending(true); setError("");
    const result = await saveTaxSettingsAction(businessId, values);
    setPending(false);
    if (result.error) return setError(result.error);
    toast.success("VAT registration settings saved."); router.refresh();
  }
  return <div className="space-y-6 max-w-4xl">
    {!isAdmin && <Callout tone="info">Only a business Administrator can change VAT registration settings.</Callout>}
    <label className="flex items-center gap-3 rounded-lg border border-border bg-surface-raised p-4 cursor-pointer select-none"><Checkbox disabled={!isAdmin} checked={values.vatRegistered} onCheckedChange={(checked) => setValues((current) => ({ ...current, vatRegistered: Boolean(checked) }))} aria-label="VAT registered" /><span><span className="block font-medium">VAT registered</span><span className="block text-sm text-muted-foreground">Enables VAT-period working papers and standard-rated Sales validation.</span></span></label>
    <div className="grid gap-5 md:grid-cols-2">
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="trn" required={values.vatRegistered}>TRN (15 digits)</Label>
          {!trnCheck.isEmpty && (
            <Badge tone={trnCheck.status === "verified" ? "success" : trnCheck.status === "format_only" ? "warning" : "danger"}>
              {trnCheck.status === "verified"
                ? "Verified Checksum"
                : trnCheck.status === "format_only"
                  ? "Format Valid · Checksum Warning"
                  : "Invalid TRN"}
            </Badge>
          )}
        </div>
        <Input
          id="trn"
          maxLength={20}
          placeholder="100000000000009"
          disabled={!isAdmin}
          value={values.trn ?? ""}
          onChange={(event) => setValues((current) => ({ ...current, trn: event.target.value }))}
        />
        <p className="text-xs text-muted-foreground">{trnCheck.message}</p>
      </div>
      <div className="space-y-1.5"><Label htmlFor="default-emirate" required={values.vatRegistered}>Default supply Emirate</Label><Select id="default-emirate" ariaLabel="Default supply Emirate" disabled={!isAdmin} value={values.defaultSupplyEmirate ?? ""} onValueChange={(value) => setValues((current) => ({ ...current, defaultSupplyEmirate: value as Emirate }))} options={EMIRATE_SELECT_OPTIONS} /></div>
      <div className="space-y-1.5"><Label htmlFor="effective-date" required={values.vatRegistered}>Registration effective date</Label><Input id="effective-date" type="date" disabled={!isAdmin} value={values.vatRegistrationEffectiveDate ?? ""} onChange={(event) => setValues((current) => ({ ...current, vatRegistrationEffectiveDate: event.target.value }))} /></div>
      <div className="space-y-1.5"><Label htmlFor="deregistration-date">Deregistration date <span className="font-normal text-muted-foreground">(optional)</span></Label><Input id="deregistration-date" type="date" disabled={!isAdmin} value={values.vatDeregistrationDate ?? ""} onChange={(event) => setValues((current) => ({ ...current, vatDeregistrationDate: event.target.value }))} /></div>
    </div>
    {error && <FormError message={error} />}
    {isAdmin && <div className="flex justify-end"><Button permission="edit" onClick={save} disabled={pending}>{pending ? "Saving…" : "Save VAT settings"}</Button></div>}
  </div>;
}


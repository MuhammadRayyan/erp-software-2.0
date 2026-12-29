"use client";
import { FormError } from "@/components/form-error";

import { useEffect, useState } from "react";
import { SaveBar } from "@/components/ui/save-bar";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { InfoTip } from "@/components/ui/info-tip";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { useUnfinished } from "@/hooks/use-unfinished";
import { useSavedHere } from "@/hooks/use-way-back";
import { CHANGES_SAVED } from "@/lib/saved-notice";
import { saveTaxSettingsAction } from "./actions";
import type { TaxSettingsInput } from "./tax-settings-input";
import { emirateLabels, emirates, type Emirate } from "./uae-vat-config";
import { Select } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { validateUaeTrn } from "./trn-validation";
import { Callout } from "@/components/ui/callout";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { RevealField } from "@/components/ui/reveal-field";
import { saveAnswer } from "@/lib/action-result";

const EMIRATE_SELECT_OPTIONS = [{ value: "", label: "Choose emirate" }, ...emirates.map((emirate) => ({ value: emirate, label: emirateLabels[emirate] }))];


export function TaxSettingsForm({ businessId, initial, isAdmin }: { businessId: string; initial: TaxSettingsInput; isAdmin: boolean }) {
  const savedHere = useSavedHere();
  const [values, setValues] = useState(initial);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [deregistrationTicked, setDeregistrationTicked] = useState(false);
  const deregistrationOn = deregistrationTicked || Boolean(values.vatDeregistrationDate);

  useEffect(() => {
    setValues(initial);
  }, [initial]);

  const isDirty =
    Boolean(values.vatRegistered) !== Boolean(initial.vatRegistered) ||
    (values.trn ?? "") !== (initial.trn ?? "") ||
    (values.defaultSupplyEmirate ?? "") !== (initial.defaultSupplyEmirate ?? "") ||
    (values.vatRegistrationEffectiveDate ?? "") !== (initial.vatRegistrationEffectiveDate ?? "") ||
    (values.vatDeregistrationDate ?? "") !== (initial.vatDeregistrationDate ?? "");
  const unfinished = useUnfinished({ name: "vat", dirty: isDirty && isAdmin, values, restore: setValues });

  const trnCheck = validateUaeTrn(values.trn);
  async function save() {
    setPending(true); setError("");
    const result = await saveAnswer(saveTaxSettingsAction(businessId, values));
    setPending(false);
    if (result.error) return setError(result.error);
    savedHere(CHANGES_SAVED);
  }
  return <div className="space-y-6 max-w-4xl">
    <UnfinishedBanner unfinished={unfinished} />
    {!isAdmin && <Callout tone="info">Only a business administrator can change VAT registration settings.</Callout>}
    <CheckboxField className="rounded-lg border border-border bg-surface-raised p-4" disabled={!isAdmin} checked={values.vatRegistered} onCheckedChange={(checked) => setValues((current) => ({ ...current, vatRegistered: Boolean(checked) }))} label="VAT registered" description="Turns on VAT returns and VAT checks on sales." />
    <div className="grid gap-5 md:grid-cols-2">
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="trn" required={values.vatRegistered}>TRN (15 digits)</Label>
          {!trnCheck.isEmpty && (
            <Badge tone={trnCheck.status === "verified" ? "success" : trnCheck.status === "format_only" ? "warning" : "danger"}>
              {trnCheck.status === "verified"
                ? "Valid TRN"
                : trnCheck.status === "format_only"
                  ? "Check this TRN"
                  : "Invalid TRN"}
            </Badge>
          )}
        </div>
        <Input
          id="trn"
          maxLength={20}
          disabled={!isAdmin}
          value={values.trn ?? ""}
          onChange={(event) => setValues((current) => ({ ...current, trn: event.target.value }))}
        />
        {trnCheck.status === "invalid" || trnCheck.status === "format_only" ? (
          <p className="text-xs text-muted-foreground">
            {trnCheck.status === "invalid"
              ? "A UAE TRN is 15 digits starting with 1."
              : "The last digit doesn’t match. Compare it with your VAT certificate."}
          </p>
        ) : null}
      </div>
      <div className="space-y-1.5"><div className="flex items-center gap-1.5"><Label htmlFor="default-emirate" required={values.vatRegistered}>Emirate</Label><InfoTip label="About emirate">The VAT return reports sales by emirate. Documents use this one unless you choose another.</InfoTip></div><Select id="default-emirate" ariaLabel="Emirate" disabled={!isAdmin} value={values.defaultSupplyEmirate ?? ""} onValueChange={(value) => setValues((current) => ({ ...current, defaultSupplyEmirate: value as Emirate }))} options={EMIRATE_SELECT_OPTIONS} /></div>
      <div className="space-y-1.5 md:col-start-1"><Label htmlFor="effective-date" required={values.vatRegistered}>Registration effective date</Label><Input id="effective-date" type="date" disabled={!isAdmin} value={values.vatRegistrationEffectiveDate ?? ""} onChange={(event) => setValues((current) => ({ ...current, vatRegistrationEffectiveDate: event.target.value }))} /></div>
      <RevealField
        className="md:col-span-2"
        label="Deregistration date"
        checked={deregistrationOn}
        disabled={!isAdmin}
        contentClassName={FIELD_WIDTH.sm}
        onCheckedChange={(next) => {
          setDeregistrationTicked(next);
          if (!next) setValues((current) => ({ ...current, vatDeregistrationDate: "" }));
        }}
      >
        <Input id="deregistration-date" aria-label="Deregistration date" type="date" disabled={!isAdmin} value={values.vatDeregistrationDate ?? ""} onChange={(event) => setValues((current) => ({ ...current, vatDeregistrationDate: event.target.value }))} />
      </RevealField>
    </div>
    {error && <FormError message={error} />}
    {isAdmin && <SaveBar dirty={isDirty} saving={pending} onSave={save} onDiscard={() => { setValues(initial); setDeregistrationTicked(false); setError(""); }} />}
  </div>;
}


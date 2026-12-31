"use client";
import { wrongDateInTheWay } from "@/lib/wrong-date";
import { FormError } from "@/components/form-error";
import { useEffect, useRef, useState } from "react";
import { SaveBar } from "@/components/ui/save-bar";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { InfoTip } from "@/components/ui/info-tip";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { useUnfinished } from "@/hooks/use-unfinished";
import { useAskedField } from "@/hooks/use-asked-field";
import { useSavedHere } from "@/hooks/use-way-back";
import { CHANGES_SAVED } from "@/lib/saved-notice";
import { saveTaxSettingsAction } from "./actions";
import type { TaxSettingsInput } from "./tax-settings-input";
import { emirateLabels, emirates, type Emirate } from "./uae-vat-config";
import { Select } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { normalizeTrnInput, trnWarning, validateUaeTrn } from "./trn-validation";
import { Callout } from "@/components/ui/callout";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { FieldError } from "@/components/ui/field-error";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { fieldErrorProps, focusFirstInvalidField } from "@/lib/form-errors";
import { RevealField } from "@/components/ui/reveal-field";
import { saveAnswer } from "@/lib/action-result";

const EMIRATE_SELECT_OPTIONS = [{ value: "", label: "Choose emirate" }, ...emirates.map((emirate) => ({ value: emirate, label: emirateLabels[emirate] }))];


export function TaxSettingsForm({ businessId, initial, isAdmin }: { businessId: string; initial: TaxSettingsInput; isAdmin: boolean }) {
  const savedHere = useSavedHere();
  const [values, setValues] = useState(initial);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[] | undefined>>({});
  const [pending, setPending] = useState(false);
  const [askRegistered, setAskRegistered] = useState(false);
  const [deregistrationTicked, setDeregistrationTicked] = useState(false);
  const deregistrationOn = deregistrationTicked || Boolean(values.vatDeregistrationDate);

  const isDirty =
    Boolean(values.vatRegistered) !== Boolean(initial.vatRegistered) ||
    (values.trn ?? "") !== (initial.trn ?? "") ||
    (values.defaultSupplyEmirate ?? "") !== (initial.defaultSupplyEmirate ?? "") ||
    (values.vatRegistrationEffectiveDate ?? "") !== (initial.vatRegistrationEffectiveDate ?? "") ||
    (values.vatDeregistrationDate ?? "") !== (initial.vatDeregistrationDate ?? "");
  const unfinished = useUnfinished({ name: "vat", dirty: isDirty && isAdmin, values, restore: setValues });
  // The page was read again (a refused save can do that too, when it renews the sign-in): what is typed stays on top of it.
  const opened = useRef(initial);
  useEffect(() => {
    if (opened.current === initial) return;
    unfinished.reread(opened.current, initial);
    opened.current = initial;
  }, [initial]); // eslint-disable-line react-hooks/exhaustive-deps -- only when the page was read again

  const trnCheck = validateUaeTrn(values.trn);
  const refusedLater = trnWarning(values.trn);
  useAskedField();
  const set = (patch: Partial<TaxSettingsInput>) => {
    setValues((current) => ({ ...current, ...patch }));
    setFieldErrors((current) => ({ ...current, ...Object.fromEntries(Object.keys(patch).map((key) => [key, undefined])) }));
  };
  const errorOf = (field: keyof TaxSettingsInput) => fieldErrors[field]?.[0];

  async function save(answer?: boolean) {
    if (wrongDateInTheWay()) return;
    // As it is stored: without spaces.
    const next = { ...values, trn: normalizeTrnInput(values.trn), ...(answer === undefined ? {} : { vatRegistered: answer }) };
    // A number without the tick would leave the business outside VAT without a word.
    if (answer === undefined && next.trn && next.trn !== initial.trn && !next.vatRegistered && !next.vatDeregistrationDate) return setAskRegistered(true);
    setAskRegistered(false);
    setValues(next);
    setPending(true); setError(""); setFieldErrors({});
    const result = await saveAnswer(saveTaxSettingsAction(businessId, next));
    setPending(false);
    if (result.error) {
      setFieldErrors(result.fieldErrors ?? {});
      // Said at the field already.
      if (result.fieldErrors) focusFirstInvalidField(undefined);
      else setError(result.error);
      return;
    }
    opened.current = next;
    savedHere(CHANGES_SAVED);
  }
  return <div className="space-y-6 max-w-4xl">
    <UnfinishedBanner unfinished={unfinished} />
    {!isAdmin && <Callout tone="info">Only a business administrator can change VAT registration settings.</Callout>}
    <CheckboxField className="rounded-lg border border-border bg-surface-raised p-4" disabled={!isAdmin} checked={values.vatRegistered} onCheckedChange={(checked) => set({ vatRegistered: Boolean(checked) })} label="VAT registered" description="Turns on VAT returns and VAT checks on sales." />
    <div className="grid gap-5 md:grid-cols-2">
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="trn" required={values.vatRegistered}>TRN (15 digits)</Label>
          {!trnCheck.isEmpty && (
            <Badge tone={trnCheck.status === "invalid" ? "danger" : trnCheck.status === "verified" && !refusedLater ? "success" : "warning"}>
              {trnCheck.status === "verified" && !refusedLater
                ? "Valid TRN"
                : trnCheck.status !== "invalid"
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
          onChange={(event) => set({ trn: event.target.value })}
          {...fieldErrorProps("trn", errorOf("trn"))}
        />
        <FieldError name="trn" message={errorOf("trn")} />
        {!errorOf("trn") && (refusedLater || trnCheck.status === "invalid" || trnCheck.status === "format_only") ? (
          <p className="text-xs text-muted-foreground">
            {trnCheck.status === "invalid"
              ? "A UAE TRN is 15 digits starting with 1."
              : refusedLater ?? "The last digit doesn’t match. Compare it with your VAT certificate."}
          </p>
        ) : null}
      </div>
      <div className="space-y-1.5"><div className="flex items-center gap-1.5"><Label htmlFor="default-emirate" required={values.vatRegistered}>Emirate</Label><InfoTip label="About emirate">The VAT return reports sales by emirate. Documents use this one unless you choose another.</InfoTip></div><Select id="default-emirate" ariaLabel="Emirate" disabled={!isAdmin} value={values.defaultSupplyEmirate ?? ""} onValueChange={(value) => set({ defaultSupplyEmirate: value as Emirate })} options={EMIRATE_SELECT_OPTIONS} ariaInvalid={Boolean(errorOf("defaultSupplyEmirate"))} /><FieldError name="defaultSupplyEmirate" message={errorOf("defaultSupplyEmirate")} /></div>
      <div className="space-y-1.5 md:col-start-1"><Label htmlFor="effective-date">Registration effective date</Label><Input id="effective-date" type="date" disabled={!isAdmin} value={values.vatRegistrationEffectiveDate ?? ""} onChange={(event) => set({ vatRegistrationEffectiveDate: event.target.value })} {...fieldErrorProps("vatRegistrationEffectiveDate", errorOf("vatRegistrationEffectiveDate"))} /><FieldError name="vatRegistrationEffectiveDate" message={errorOf("vatRegistrationEffectiveDate")} /></div>
      <RevealField
        className="md:col-span-2"
        label="Deregistration date"
        checked={deregistrationOn}
        disabled={!isAdmin}
        contentClassName={FIELD_WIDTH.sm}
        onCheckedChange={(next) => {
          setDeregistrationTicked(next);
          if (!next) set({ vatDeregistrationDate: "" });
        }}
      >
        <Input id="deregistration-date" aria-label="Deregistration date" type="date" disabled={!isAdmin} value={values.vatDeregistrationDate ?? ""} onChange={(event) => set({ vatDeregistrationDate: event.target.value })} {...fieldErrorProps("vatDeregistrationDate", errorOf("vatDeregistrationDate"))} />
        <FieldError name="vatDeregistrationDate" message={errorOf("vatDeregistrationDate")} />
      </RevealField>
    </div>
    {error && <FormError message={error} />}
    {isAdmin && <SaveBar dirty={isDirty} saving={pending} onSave={() => save()} onDiscard={() => { setValues(initial); setDeregistrationTicked(false); setError(""); setFieldErrors({}); }} />}
    <DialogRoot open={askRegistered} onOpenChange={setAskRegistered} unsaved={false}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Is this business registered for VAT?</DialogTitle>
        <div className="mt-5 flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => save(false)}>No</Button>
          <Button type="button" onClick={() => save(true)}>Yes, it is</Button>
        </div>
      </DialogContent>
    </DialogRoot>
  </div>;
}


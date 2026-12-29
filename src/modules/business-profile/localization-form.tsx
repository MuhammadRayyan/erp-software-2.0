"use client";

import { useEffect, useMemo, useState } from "react";
import { Calendar, DollarSign } from "lucide-react";
import { ChoiceCard, ChoiceCardGroup } from "@/components/ui/choice-card";
import { InfoTip } from "@/components/ui/info-tip";
import { SaveBar } from "@/components/ui/save-bar";
import { Combobox } from "@/components/ui/combobox";
import { Label } from "@/components/ui/label";
import { FormError } from "@/components/form-error";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { useSavedHere } from "@/hooks/use-way-back";
import { CHANGES_SAVED } from "@/lib/saved-notice";
import { updateLocalizationAction } from "./actions";
import type { LocalizationInput } from "./business-profile-input";
import type { ResolvedBusinessProfile } from "./business-profile-service";
import { Callout } from "@/components/ui/callout";
import { saveAnswer } from "@/lib/action-result";

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const DATE_FORMAT_OPTIONS = [
  { id: "DD MMM YYYY", label: "31 Dec 2026" },
  { id: "DD/MM/YYYY", label: "31/12/2026" },
  { id: "YYYY-MM-DD", label: "2026-12-31" },
  { id: "MM/DD/YYYY", label: "12/31/2026" },
] as const;

export function LocalizationForm({
  businessId,
  initial,
  isAdmin,
}: {
  businessId: string;
  initial: ResolvedBusinessProfile;
  isAdmin: boolean;
}) {
  const baseline = useMemo<LocalizationInput>(
    () => ({
      dateFormat: initial.dateFormat,
      financialYearStartMonth: initial.financialYearStartMonth,
    }),
    [initial.dateFormat, initial.financialYearStartMonth],
  );
  const [values, setValues] = useState<LocalizationInput>(baseline);
  const [saved, setSaved] = useState<LocalizationInput>(baseline);

  const savedHere = useSavedHere();
  const [serverError, setServerError] = useState("");
  const [pending, setPending] = useState(false);

  useEffect(() => {
    setValues(baseline);
    setSaved(baseline);
  }, [baseline]);

  const isDirty =
    values.dateFormat !== saved.dateFormat ||
    values.financialYearStartMonth !== saved.financialYearStartMonth;
  useUnsavedChanges(isDirty && isAdmin);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin) return;

    setPending(true);
    setServerError("");

    const res = await saveAnswer(updateLocalizationAction(businessId, values));
    setPending(false);

    if (res.error) {
      setServerError(res.error);
    } else {
      setSaved(values);
      savedHere(CHANGES_SAVED);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-8 max-w-4xl">
      {!isAdmin && (
        <Callout tone="info">
          Only a business administrator can change regional and localization settings.
        </Callout>
      )}
      {/* Date Format Selection */}
      <section className="rounded-lg border border-border bg-surface-raised p-6 shadow-xs space-y-4">
        <div className="flex items-center gap-2 border-b border-border pb-3">
          <Calendar className="size-4 text-primary" />
          <h2 className="text-base font-semibold text-foreground">Dates on documents</h2>
          <InfoTip label="About dates on documents">For documents, statements, report PDFs and emails. The app itself always shows 31 Dec 2026.</InfoTip>
        </div>
        <ChoiceCardGroup ariaLabel="Dates on documents" className="sm:grid-cols-4">
          {DATE_FORMAT_OPTIONS.map((opt) => (
            <ChoiceCard
              key={opt.id}
              selected={values.dateFormat === opt.id}
              onSelect={() => setValues({ ...values, dateFormat: opt.id })}
              disabled={!isAdmin}
              title={opt.label}
            />
          ))}
        </ChoiceCardGroup>
      </section>

      {/* Financial Year Start Month */}
      <section className="rounded-lg border border-border bg-surface-raised p-6 shadow-xs space-y-4">
        <div className="flex items-center gap-2 border-b border-border pb-3">
          <DollarSign className="size-4 text-primary" />
          <h2 className="text-base font-semibold text-foreground">Financial & fiscal year</h2>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="fiscalStart">Fiscal year start month</Label>
            <Combobox
              id="fiscalStart"
              ariaLabel="Fiscal year start month"
              searchable={false}
              disabled={!isAdmin}
              value={String(values.financialYearStartMonth)}
              onValueChange={(next) =>
                setValues({ ...values, financialYearStartMonth: Number(next) || 1 })
              }
              options={MONTH_NAMES.map((name, idx) => ({
                value: String(idx + 1),
                label: `${name} (Month ${idx + 1})`,
              }))}
            />
          </div>
          <div className="space-y-1.5">
            <Label>Base currency</Label>
            <div className="flex h-10 items-center rounded-md border border-border bg-surface-muted/50 px-3 text-sm font-medium text-foreground">
              {initial.baseCurrency}
            </div>
          </div>
        </div>
      </section>

      {serverError && <FormError message={serverError} />}

      {isAdmin && (
        <SaveBar
          dirty={isDirty}
          saving={pending}
          onDiscard={() => {
            setValues(saved);
            setServerError("");
          }}
        />
      )}
    </form>
  );
}

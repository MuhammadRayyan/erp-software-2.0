"use client";

import { useEffect, useMemo, useState } from "react";
import { Calendar, Clock, DollarSign } from "lucide-react";
import { toast } from "@/lib/toast";
import { ChoiceCard, ChoiceCardGroup } from "@/components/ui/choice-card";
import { SaveBar } from "@/components/ui/save-bar";
import { Combobox } from "@/components/ui/combobox";
import { Label } from "@/components/ui/label";
import { FormError } from "@/components/form-error";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { updateLocalizationAction } from "./actions";
import type { LocalizationInput } from "./business-profile-input";
import type { ResolvedBusinessProfile } from "./business-profile-service";
import { Callout } from "@/components/ui/callout";

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const DATE_FORMAT_OPTIONS = [
  { id: "DD/MM/YYYY", label: "DD/MM/YYYY", example: "31/12/2026", description: "Standard UAE & international" },
  { id: "YYYY-MM-DD", label: "YYYY-MM-DD", example: "2026-12-31", description: "ISO 8601 standard" },
  { id: "MM/DD/YYYY", label: "MM/DD/YYYY", example: "12/31/2026", description: "US standard" },
  { id: "DD MMM YYYY", label: "DD MMM YYYY", example: "31 Dec 2026", description: "Long format with month name" },
] as const;

function FormatTitle({ label, example }: { label: string; example: string }) {
  return (
    <span className="flex items-center gap-2">
      {label}
      <span className="rounded bg-surface-muted px-1.5 py-0.5 font-mono text-xs font-normal text-muted-foreground">{example}</span>
    </span>
  );
}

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
      timeFormat: initial.timeFormat,
      financialYearStartMonth: initial.financialYearStartMonth,
    }),
    [initial.dateFormat, initial.timeFormat, initial.financialYearStartMonth],
  );
  const [values, setValues] = useState<LocalizationInput>(baseline);
  const [saved, setSaved] = useState<LocalizationInput>(baseline);

  const [serverError, setServerError] = useState("");
  const [pending, setPending] = useState(false);

  useEffect(() => {
    setValues(baseline);
    setSaved(baseline);
  }, [baseline]);

  const isDirty =
    values.dateFormat !== saved.dateFormat ||
    values.timeFormat !== saved.timeFormat ||
    values.financialYearStartMonth !== saved.financialYearStartMonth;
  useUnsavedChanges(isDirty && isAdmin);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin) return;

    setPending(true);
    setServerError("");

    const res = await updateLocalizationAction(businessId, values);
    setPending(false);

    if (res.error) {
      setServerError(res.error);
      toast.error(res.error);
    } else {
      setSaved(values);
      toast.success("Regional and localization settings updated.");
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
          <h2 className="text-base font-semibold text-foreground">Date format</h2>
        </div>
        <ChoiceCardGroup ariaLabel="Date format" className="sm:grid-cols-2">
          {DATE_FORMAT_OPTIONS.map((opt) => (
            <ChoiceCard
              key={opt.id}
              selected={values.dateFormat === opt.id}
              onSelect={() => setValues({ ...values, dateFormat: opt.id })}
              disabled={!isAdmin}
              title={<FormatTitle label={opt.label} example={opt.example} />}
              description={opt.description}
            />
          ))}
        </ChoiceCardGroup>
      </section>

      {/* Time Format */}
      <section className="rounded-lg border border-border bg-surface-raised p-6 shadow-xs space-y-4">
        <div className="flex items-center gap-2 border-b border-border pb-3">
          <Clock className="size-4 text-primary" />
          <h2 className="text-base font-semibold text-foreground">Time format</h2>
        </div>
        <ChoiceCardGroup ariaLabel="Time format" className="sm:grid-cols-2">
          {[
            { id: "12h" as const, label: "12-hour clock", example: "02:30 PM", desc: "Standard am/pm time" },
            { id: "24h" as const, label: "24-hour clock", example: "14:30", desc: "Military / ISO 24h time" },
          ].map((t) => (
            <ChoiceCard
              key={t.id}
              selected={values.timeFormat === t.id}
              onSelect={() => setValues({ ...values, timeFormat: t.id })}
              disabled={!isAdmin}
              title={<FormatTitle label={t.label} example={t.example} />}
              description={t.desc}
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

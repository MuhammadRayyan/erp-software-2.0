"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useActionPermission } from "@/components/permissions-provider";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { FormField } from "@/components/ui/form-field";
import { Label } from "@/components/ui/label";
import { SaveBar } from "@/components/ui/save-bar";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useUnfinished } from "@/hooks/use-unfinished";
import { saveAnswer } from "@/lib/action-result";
import { CHANGES_SAVED } from "@/lib/saved-notice";
import { toast } from "@/lib/toast";
import { saveDefaultsAction } from "./actions";
import type { DefaultsSide, SideDefaultsInput } from "./form-defaults-input";
import type { SideDefaults } from "./side-defaults-service";

type Values = Required<SideDefaultsInput>;
type Both = Record<DefaultsSide, Values>;
type Shared = keyof SideDefaults["differs"];

const WORDS: Record<DefaultsSide, { title: string; account: string; notes: string }> = {
  sales: { title: "Sales", account: "Sales account", notes: "Notes on delivery notes" },
  purchases: { title: "Purchases", account: "Expense account", notes: "Notes on goods receipts" },
};
const SIDES = ["sales", "purchases"] as const;

const valuesOf = ({ amountsIncludeTax, taxCodeId, accountId, paymentTermId, notes, stockNotes }: SideDefaults): Values => ({ amountsIncludeTax, taxCodeId, accountId, paymentTermId, notes, stockNotes });

/** Settings → Defaults: what new documents start with, a block for sales and one for purchases. Each can still be changed on the document. */
export function DefaultsForm({ businessId, initial, options, showStock, billReading }: {
  businessId: string;
  initial: Record<DefaultsSide, SideDefaults>;
  options: Record<DefaultsSide, Record<"taxCodes" | "accounts" | "paymentTerms", ComboboxOption[]>>;
  /** The business keeps stock. */
  showStock: boolean;
  billReading?: ReactNode;
}) {
  const router = useRouter();
  const canEdit = useActionPermission("edit");
  const start: Both = { sales: valuesOf(initial.sales), purchases: valuesOf(initial.purchases) };
  const [saved, setSaved] = useState(start);
  const [values, setValues] = useState(start);
  /** To write on every document although what is shown didn't change ("sales.taxCodeId"). */
  const [sameForAll, setSameForAll] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const changedOf = (side: DefaultsSide) => (Object.keys(values[side]) as (keyof Values)[]).filter((key) => values[side][key] !== saved[side][key] || sameForAll.includes(`${side}.${key}`));
  const dirty = SIDES.some((side) => changedOf(side).length > 0);
  const unfinished = useUnfinished({ dirty, values, restore: setValues });

  async function save() {
    setSaving(true);
    const sent = Object.fromEntries(SIDES.map((side) => [side, Object.fromEntries(changedOf(side).map((key) => [key, values[side][key]]))]));
    const result = await saveAnswer(saveDefaultsAction(businessId, sent));
    setSaving(false);
    if (result.error) return void toast.error(result.error);
    setSaved(values);
    setSameForAll([]);
    toast.success(CHANGES_SAVED);
    router.refresh();
  }

  const block = (side: DefaultsSide) => {
    const id = (name: string) => `${side}-${name}`;
    const set = <K extends keyof Values>(key: K) => (value: Values[K]) => setValues((current) => ({ ...current, [side]: { ...current[side], [key]: value } }));
    const { differs, paymentTermDays } = initial[side];
    const different = (key: Shared) => {
      const documents = differs[key];
      if (!documents.length || changedOf(side).includes(key)) return null;
      return (
        <p className="text-xs text-muted-foreground">
          Different on: {documents.join(", ").toLowerCase()}.{" "}
          {canEdit && <button type="button" className="font-medium text-primary hover:underline" onClick={() => setSameForAll((current) => [...current, `${side}.${key}`])}>Same for all</button>}
        </p>
      );
    };
    const choice = (key: "taxCodeId" | "accountId" | "paymentTermId", label: string, from: ComboboxOption[], none: string) => (
      <FormField label={label} htmlFor={id(key)}>
        <Combobox id={id(key)} value={values[side][key]} onValueChange={set(key)} options={from} allowClear clearLabel={none} placeholder={none} disabled={!canEdit} />
        {key === "paymentTermId" ? null : different(key)}
      </FormField>
    );
    const notes = (key: "notes" | "stockNotes", label: string) => (
      <FormField label={label} htmlFor={id(key)}>
        <Textarea id={id(key)} rows={3} value={values[side][key]} disabled={!canEdit} onChange={(event) => set(key)(event.target.value)} />
      </FormField>
    );
    return (
      <section key={side} aria-labelledby={id("defaults")} className="space-y-5 rounded-lg border border-border bg-surface-raised p-5">
        <h2 id={id("defaults")} className="text-base font-semibold">{WORDS[side].title}</h2>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor={id("amountsIncludeTax")}>Prices include VAT</Label>
            <Switch id={id("amountsIncludeTax")} checked={values[side].amountsIncludeTax} disabled={!canEdit} onCheckedChange={set("amountsIncludeTax")} />
          </div>
          {different("amountsIncludeTax")}
        </div>
        {choice("taxCodeId", "Tax code", options[side].taxCodes, "Automatic")}
        {choice("accountId", WORDS[side].account, options[side].accounts, "Automatic")}
        {choice("paymentTermId", "Payment term", options[side].paymentTerms, paymentTermDays === null ? "Business default" : `${paymentTermDays} days`)}
        {notes("notes", WORDS[side].notes)}
        {side === "purchases" && showStock ? notes("stockNotes", "Notes on stock adjustments") : null}
        {side === "purchases" ? billReading : null}
      </section>
    );
  };

  return (
    <div className="space-y-5">
      <UnfinishedBanner unfinished={unfinished} />
      <div className="grid items-start gap-5 md:grid-cols-2">{SIDES.map(block)}</div>
      {canEdit ? <SaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={() => { setValues(saved); setSameForAll([]); }} /> : null}
    </div>
  );
}

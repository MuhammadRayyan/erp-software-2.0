"use client";

import { useMemo, useRef } from "react";
import { Controller, useWatch } from "react-hook-form";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps } from "@/lib/form-errors";
import { useDocumentTotals } from "@/components/documents/document-calculations";
import type { TradeDocumentFormSlot } from "@/components/documents/trade-document-form";
import { formatMoney } from "@/core/format";
import { proformaRequestAmounts, proformaRequestLabel, type ProformaRequestMode } from "./proforma-math";

/** An order or quote a pro forma can name; `partyId` is its customer or supplier. */
export type ProformaLinkOption = { id: string; number: string; partyId: string; date?: string };

/** The order and the quote the pro forma is made for (both optional, for reference). */
export function ProformaLinkFields({
  slot,
  orders,
  quotes,
  orderField,
  quoteField,
  orderLabel,
  quoteLabel,
  partyField,
}: {
  slot: TradeDocumentFormSlot;
  orders: ProformaLinkOption[];
  quotes: ProformaLinkOption[];
  orderField: string;
  quoteField: string;
  orderLabel: string;
  quoteLabel: string;
  partyField: string;
}) {
  const { getValues, setValue } = slot;
  // Choosing an order or quote fills in the form, or its customer (supplier) alone once lines are typed.
  const pick = (source: "orderId" | "quoteId", list: ProformaLinkOption[], id: string) => {
    const found = list.find((entry) => entry.id === id);
    if (found && !getValues(partyField)) setValue(partyField, found.partyId, { shouldDirty: true });
    slot.fillFrom(source, id);
  };
  return (
    <>
      <LinkPicker slot={slot} field={orderField} label={orderLabel} noun="order" list={orders} onPick={(id) => pick("orderId", orders, id)} />
      <LinkPicker slot={slot} field={quoteField} label={quoteLabel} noun="quote" list={quotes} onPick={(id) => pick("quoteId", quotes, id)} />
    </>
  );
}

function LinkPicker({ slot, field: name, label, noun, list, onPick }: {
  slot: TradeDocumentFormSlot;
  field: string;
  label: string;
  noun: string;
  list: ProformaLinkOption[];
  onPick: (id: string) => void;
}) {
  const { control, partyId } = slot;
  const linkedId = useWatch({ control, name });
  // The party's documents, plus the one linked now (still shown after the party is changed, so the link is visible).
  const options = useMemo<ComboboxOption[]>(
    () => list.filter((entry) => !partyId || entry.partyId === partyId || entry.id === linkedId).map((entry) => ({ value: entry.id, label: entry.number, description: entry.date })),
    [list, partyId, linkedId],
  );
  return (
    <div className="space-y-1.5">
      <Label htmlFor={name}>{label}</Label>
      <Controller
        control={control}
        name={name}
        render={({ field }) => (
          <Combobox
            ref={field.ref}
            id={name}
            ariaLabel={label}
            options={options}
            value={field.value ?? ""}
            onValueChange={(next) => { field.onChange(next); onPick(next); }}
            allowClear
            clearLabel={`No ${noun}`}
            placeholder={`No ${noun}`}
            searchPlaceholder={`Search ${noun}…`}
          />
        )}
      />
    </div>
  );
}

const REQUEST_MODE_OPTIONS: { value: ProformaRequestMode; label: string }[] = [
  { value: "full", label: "Full amount" },
  { value: "percentage", label: "Percentage" },
  { value: "amount", label: "Amount" },
];

/**
 * How much the pro forma asks for (all of it, a percentage or an amount), in
 * the pricing options box under "Discount on total" and laid out like it.
 */
export function ProformaRequestFields({ slot }: { slot: TradeDocumentFormSlot }) {
  const { control, register, setValue, errors } = slot;
  const mode = (useWatch({ control, name: "requestMode" }) as ProformaRequestMode | undefined) ?? "full";
  const valueError = (errors.requestValue?.message as string | undefined) ?? undefined;
  const { ref: valueRef, ...valueField } = register("requestValue");
  const inputRef = useRef<HTMLInputElement | null>(null);

  // A new mode starts with an empty value: "40" meant 40% and must not become 40.00.
  function changeMode(next: string) {
    if (next === mode) return;
    setValue("requestMode", next, { shouldDirty: true });
    setValue("requestValue", "", { shouldDirty: true, shouldValidate: Boolean(errors.requestValue) });
    if (next !== "full") requestAnimationFrame(() => inputRef.current?.focus());
  }

  return (
    <div className="space-y-1">
      <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1.5">
        <label htmlFor="requestMode" className="text-xs font-medium text-foreground">Amount asked for</label>
        <div className="flex items-center gap-1.5">
          <div className="w-[8.5rem] shrink-0">
            <Select id="requestMode" size="sm" value={mode} onValueChange={changeMode} options={REQUEST_MODE_OPTIONS} />
          </div>
          {mode !== "full" ? (
            <>
              <Input
                id="requestValue"
                ref={(node) => {
                  inputRef.current = node;
                  valueRef(node);
                }}
                aria-label="Amount asked for value"
                inputMode="decimal"
                className="money h-8 w-[5.25rem] min-w-0 px-2 text-right text-xs"
                {...fieldErrorProps("requestValue", valueError)}
                {...valueField}
              />
              {mode === "percentage" ? <span className="text-xs text-muted-foreground">%</span> : null}
            </>
          ) : null}
        </div>
      </div>
      {mode !== "full" ? (
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {mode === "amount" ? (
            <Controller
              control={control}
              name="requestIncludesVat"
              render={({ field }) => (
                <CheckboxField className="text-xs" label="Amount includes VAT" checked={Boolean(field.value)} onCheckedChange={(checked) => field.onChange(checked === true)} />
              )}
            />
          ) : null}
          <Controller
            control={control}
            name="showFullValue"
            render={({ field }) => (
              <CheckboxField className="text-xs" label="Print the full value above it" checked={field.value !== false} onCheckedChange={(checked) => field.onChange(checked === true)} />
            )}
          />
        </div>
      ) : null}
      <FieldError name="requestValue" message={valueError} />
    </div>
  );
}

/** Under the totals: what the pro forma asks for (as the server will work it out). */
export function ProformaRequestSummary({ slot }: { slot: TradeDocumentFormSlot }) {
  const { control, taxCodes, minorUnit, currencyCode } = slot;
  const totals = useDocumentTotals({ control, taxCodes, minorUnit });
  const mode = (useWatch({ control, name: "requestMode" }) as ProformaRequestMode | undefined) ?? "full";
  const value = (useWatch({ control, name: "requestValue" }) as string | undefined) ?? "";
  const includesVat = Boolean(useWatch({ control, name: "requestIncludesVat" }));
  if (mode === "full") return null;
  let asked: ReturnType<typeof proformaRequestAmounts> | null = null;
  let problem = "";
  try {
    asked = proformaRequestAmounts(totals, { mode, value, includesVat }, minorUnit);
  } catch (error) {
    problem = error instanceof Error ? error.message : "Check the amount asked for.";
  }
  const content = asked ? (
    <dl className="space-y-1">
      <div className="flex justify-between"><dt className="text-muted-foreground">{proformaRequestLabel({ mode, value })}</dt><dd className="money">{formatMoney(asked.subtotalMinor, currencyCode)}</dd></div>
      <div className="flex justify-between"><dt className="text-muted-foreground">VAT</dt><dd className="money">{formatMoney(asked.taxMinor, currencyCode)}</dd></div>
      <div className="flex justify-between font-semibold"><dt>Amount asked for</dt><dd className="money">{formatMoney(asked.totalMinor, currencyCode)}</dd></div>
    </dl>
  ) : <p className="text-warning">{problem}</p>;
  return <div className="mt-3 rounded-lg border border-border bg-surface-muted/40 p-3 text-sm" aria-label="Amount asked for">{content}</div>;
}

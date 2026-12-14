"use client";

import { useMemo } from "react";
import { Controller, useWatch } from "react-hook-form";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { FieldError } from "@/components/ui/field-error";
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
  const { control, setValue, getValues, partyId } = slot;
  const orderOptions = useMemo<ComboboxOption[]>(
    () => orders.filter((order) => !partyId || order.partyId === partyId).map((order) => ({ value: order.id, label: order.number, description: order.date })),
    [orders, partyId],
  );
  const quoteOptions = useMemo<ComboboxOption[]>(
    () => quotes.filter((quote) => !partyId || quote.partyId === partyId).map((quote) => ({ value: quote.id, label: quote.number, description: quote.date })),
    [quotes, partyId],
  );
  const pick = (list: ProformaLinkOption[], id: string) => {
    const found = list.find((entry) => entry.id === id);
    if (found && !getValues(partyField)) setValue(partyField, found.partyId, { shouldDirty: true });
  };
  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor={orderField}>{orderLabel}</Label>
        <Controller
          control={control}
          name={orderField}
          render={({ field }) => (
            <Combobox
              ref={field.ref}
              id={orderField}
              ariaLabel={orderLabel}
              options={orderOptions}
              value={field.value ?? ""}
              onValueChange={(next) => { field.onChange(next); pick(orders, next); }}
              allowClear
              clearLabel="No order"
              placeholder="No order"
              searchPlaceholder="Search order…"
            />
          )}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={quoteField}>{quoteLabel}</Label>
        <Controller
          control={control}
          name={quoteField}
          render={({ field }) => (
            <Combobox
              ref={field.ref}
              id={quoteField}
              ariaLabel={quoteLabel}
              options={quoteOptions}
              value={field.value ?? ""}
              onValueChange={(next) => { field.onChange(next); pick(quotes, next); }}
              allowClear
              clearLabel="No quote"
              placeholder="No quote"
              searchPlaceholder="Search quote…"
            />
          )}
        />
      </div>
    </>
  );
}

/** How much the pro forma asks for: all of it, a percentage or an amount. */
export function ProformaRequestFields({ slot }: { slot: TradeDocumentFormSlot }) {
  const { control, register, setValue, errors } = slot;
  const mode = (useWatch({ control, name: "requestMode" }) as ProformaRequestMode | undefined) ?? "full";
  const valueError = (errors.requestValue?.message as string | undefined) ?? undefined;
  return (
    <div className="space-y-3 md:col-span-3">
      <div className="flex flex-wrap items-end gap-4">
        <div className="space-y-1.5">
          <Label>Amount asked for</Label>
          <SegmentedControl
            ariaLabel="Amount asked for"
            size="md"
            value={mode}
            onValueChange={(next) => setValue("requestMode", next, { shouldDirty: true })}
            options={[
              { value: "full", label: "Full amount" },
              { value: "percentage", label: "Percentage" },
              { value: "amount", label: "Amount" },
            ]}
          />
        </div>
        {mode !== "full" && (
          <div className="space-y-1.5">
            <Label htmlFor="requestValue" required>{mode === "percentage" ? "Percentage" : "Amount"}</Label>
            <div className="flex items-center gap-2">
              <Input id="requestValue" inputMode="decimal" className={mode === "percentage" ? "w-28" : "w-44"} aria-invalid={Boolean(valueError)} {...register("requestValue")} />
              {mode === "percentage" && <span className="text-sm text-muted-foreground">%</span>}
            </div>
          </div>
        )}
        {mode === "amount" && (
          <Controller
            control={control}
            name="requestIncludesVat"
            render={({ field }) => (
              <CheckboxField className="pb-2" label="Amount includes VAT" checked={Boolean(field.value)} onCheckedChange={(checked) => field.onChange(checked === true)} />
            )}
          />
        )}
        {mode !== "full" && (
          <Controller
            control={control}
            name="showFullValue"
            render={({ field }) => (
              <CheckboxField className="pb-2" label="Print the full value above it" checked={field.value !== false} onCheckedChange={(checked) => field.onChange(checked === true)} />
            )}
          />
        )}
      </div>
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

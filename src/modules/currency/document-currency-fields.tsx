"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";
import { useParams } from "next/navigation";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import Link from "@/components/ui/link";
import { formatDate } from "@/core/format";
import { fixedRateOf, hasRate } from "./rates";

export type DocumentCurrencyOption = {
  code: string;
  name: string;
  minorUnit: number;
};

export type DocumentRateOption = {
  id: string;
  currencyCode: string;
  rateDate: string;
  rateToBase: string;
  source: "Manual" | "CBUAE";
  sourceReference: string | null;
};

type PickedRate = Pick<DocumentRateOption, "rateDate" | "rateToBase" | "source"> & { id?: string };

/**
 * The rate a document gets by itself, as `resolveRateSnapshot` finds it: the
 * newest on or before its date, the Central Bank's first (`bankRate`: money
 * received or paid goes by the newest, whoever it is from).
 */
export function pickAutoExchangeRate(
  rates: readonly DocumentRateOption[],
  currencyCode: string,
  relevantDate: string,
  bankRate = false,
): DocumentRateOption | undefined {
  return rates
    .filter((rate) => rate.currencyCode === currencyCode && rate.rateDate <= relevantDate)
    .sort((a, b) => {
      const bySource = a.source === b.source ? 0 : a.source === "CBUAE" ? -1 : 1;
      const byDate = b.rateDate.localeCompare(a.rateDate);
      return bankRate ? byDate || bySource : bySource || byDate;
    })[0];
}

export function DocumentCurrencyFields({
  baseCurrencyCode,
  currencies,
  rates,
  currencyCode,
  exchangeRateToBase,
  exchangeRateDate,
  exchangeRateSource,
  relevantDate,
  disabled = false,
  lockCurrency = false,
  bankRate = false,
  compact = false,
  onChange,
}: {
  baseCurrencyCode: string;
  currencies: DocumentCurrencyOption[];
  rates: DocumentRateOption[];
  currencyCode: string;
  exchangeRateToBase: string;
  exchangeRateDate: string;
  exchangeRateSource: string;
  relevantDate: string;
  disabled?: boolean;
  lockCurrency?: boolean;
  /** Money received or paid: the bank's rate, not the Central Bank's. */
  bankRate?: boolean;
  /** One row (label beside a small picker), for the pricing box under the line items. */
  compact?: boolean;
  onChange: (field: "currencyCode" | "exchangeRateToBase" | "exchangeRateDate" | "exchangeRateSource", value: string) => void;
}) {
  const foreign = currencyCode !== baseCurrencyCode;
  const businessId = useParams<{ businessId?: string }>()?.businessId;
  const prevRelevantDateRef = useRef(relevantDate);
  const typed = exchangeRateSource === "Typed";

  const rateFor = useCallback((code: string): PickedRate | undefined => {
    const fixed = fixedRateOf(code, baseCurrencyCode);
    return pickAutoExchangeRate(rates, code, relevantDate, bankRate) ?? (fixed ? { rateToBase: fixed, rateDate: relevantDate, source: "CBUAE" } : undefined);
  }, [rates, relevantDate, bankRate, baseCurrencyCode]);
  const matchedRate = useMemo(() => (foreign ? rateFor(currencyCode) : undefined), [foreign, rateFor, currencyCode]);

  const setRate = useCallback((rate: PickedRate | undefined) => {
    onChange("exchangeRateToBase", rate?.rateToBase ?? "");
    onChange("exchangeRateDate", rate?.rateDate ?? "");
    onChange("exchangeRateSource", rate?.source ?? "");
  }, [onChange]);

  // The rate follows the document's date, and a newer one that was added since,
  // until somebody types one: that is the rate of the document's own date.
  useEffect(() => {
    const dateChanged = prevRelevantDateRef.current !== relevantDate;
    prevRelevantDateRef.current = relevantDate;
    if (disabled || !foreign) return;
    if (typed) {
      if (exchangeRateDate !== relevantDate) onChange("exchangeRateDate", relevantDate);
      return;
    }
    const known = hasRate(exchangeRateToBase);
    if (known && !dateChanged && !(matchedRate && matchedRate.rateDate > exchangeRateDate)) return;
    if (!known && !matchedRate) return;
    if (exchangeRateToBase === matchedRate?.rateToBase && exchangeRateDate === matchedRate.rateDate && exchangeRateSource === matchedRate.source) return;
    setRate(matchedRate);
  }, [disabled, foreign, typed, relevantDate, matchedRate, exchangeRateToBase, exchangeRateDate, exchangeRateSource, onChange, setRate]);

  function typeRate(value: string) {
    onChange("exchangeRateToBase", value);
    onChange("exchangeRateDate", relevantDate);
    onChange("exchangeRateSource", "Typed");
  }

  const currencyOptions = useMemo<ComboboxOption[]>(
    () =>
      currencies.map((currency) => ({
        value: currency.code,
        label: `${currency.code} — ${currency.name}`,
        badge: currency.code === baseCurrencyCode ? "Base" : undefined,
        keywords: [currency.code, currency.name],
      })),
    [currencies, baseCurrencyCode],
  );

  function selectCurrency(code: string) {
    if (!code) return;
    onChange("currencyCode", code);
    if (code === baseCurrencyCode) {
      onChange("exchangeRateToBase", "1");
      onChange("exchangeRateDate", relevantDate);
      onChange("exchangeRateSource", "Base");
      return;
    }
    setRate(rateFor(code));
  }

  const missing = foreign && !hasRate(exchangeRateToBase);
  const picker = (
    <Combobox
      id="currencyCode"
      ariaLabel="Currency"
      options={currencyOptions}
      value={currencyCode}
      disabled={disabled || lockCurrency}
      onValueChange={selectCurrency}
      placeholder="Select currency"
      searchPlaceholder="Search currency…"
      {...(compact ? { size: "sm" as const } : {})}
    />
  );

  return (
    <div className={compact ? "space-y-1" : "space-y-1.5"}>
      {compact ? (
        <div className="flex items-center gap-3 text-xs font-medium text-foreground">
          <Label htmlFor="currencyCode" className="w-20 shrink-0 text-xs">Currency</Label>
          <div className="w-44">{picker}</div>
        </div>
      ) : (
        <>
          <Label htmlFor="currencyCode">Currency</Label>
          {picker}
        </>
      )}
      {foreign && (
        <div className="flex items-center gap-3 text-xs">
          {compact ? <Label htmlFor="exchangeRateToBase" className="w-20 shrink-0 text-xs">Rate</Label> : null}
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
            <span className="whitespace-nowrap">1 {currencyCode} =</span>
            <Input
              id="exchangeRateToBase"
              name="exchangeRateToBase"
              aria-label={`Exchange rate, ${baseCurrencyCode} for 1 ${currencyCode}`}
              aria-invalid={missing || undefined}
              inputMode="decimal"
              autoComplete="off"
              disabled={disabled}
              className="h-8 w-24 text-xs tabular-nums"
              value={hasRate(exchangeRateToBase) || typed ? exchangeRateToBase : ""}
              onChange={(event) => typeRate(event.target.value.trim())}
              onBlur={() => { if (typed && !hasRate(exchangeRateToBase)) setRate(matchedRate); }}
            />
            <span>{baseCurrencyCode}</span>
            {hasRate(exchangeRateToBase) && exchangeRateDate && exchangeRateDate !== relevantDate ? <span className="text-muted-foreground">of {formatDate(exchangeRateDate)}</span> : null}
          </div>
        </div>
      )}
      {missing && !disabled && (
        <p className="text-xs text-danger">
          No rate for {currencyCode} on this date yet. Type it here, or add it in <Link href={`/b/${businessId}/settings/currencies`} className="font-medium underline">Currencies</Link>.
        </p>
      )}
      <input type="hidden" name="exchangeRateDate" value={exchangeRateDate} readOnly />
      <input type="hidden" name="exchangeRateSource" value={exchangeRateSource} readOnly />
    </div>
  );
}

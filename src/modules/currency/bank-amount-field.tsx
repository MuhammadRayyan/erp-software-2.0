"use client";

import { useEffect, useState } from "react";
import { FieldError } from "@/components/ui/field-error";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDate } from "@/core/format";
import { cn } from "@/lib/cn";
import { fieldErrorProps } from "@/lib/form-errors";
import { convertToBase, impliedRate, minorToCurrencyInput, parseCurrencyAmountToMinor } from "./conversion";
import { hasRate, rateText } from "./rates";

const minorOf = (value: string, minorUnit: number) => {
  try {
    return parseCurrencyAmountToMinor(value, minorUnit);
  } catch {
    return 0;
  }
};

/**
 * What a foreign receipt or payment came to in the account, in the base
 * currency. Filled in from the day's rate; typed over from the bank statement,
 * the rate follows from it.
 */
export function BankAmountField({ id, label, baseCurrencyCode, baseMinorUnit, currencyCode, minorUnit, amountMinor, rate, rateDate, date, value, readOnly, error, onChange, onRate }: {
  id: string;
  label: string;
  baseCurrencyCode: string;
  baseMinorUnit: number;
  currencyCode: string;
  minorUnit: number;
  /** The receipt or payment itself, in its own currency. */
  amountMinor: number;
  rate: string;
  rateDate: string;
  /** The day of the receipt or payment. */
  date: string;
  /** As typed; empty while it follows from the rate. */
  value: string;
  readOnly?: boolean;
  error?: string;
  onChange: (value: string) => void;
  /** The rate the typed amount stands for; an empty one: the day's again. */
  onRate: (rate: { exchangeRateToBase: string; exchangeRateDate: string; exchangeRateSource: "" | "Typed" }) => void;
}) {
  const [clearing, setClearing] = useState(false);
  const typedMinor = minorOf(value, baseMinorUnit);
  const typedRate = typedMinor > 0 && amountMinor > 0 && !readOnly ? impliedRate(typedMinor, baseMinorUnit, amountMinor, minorUnit) : "";
  useEffect(() => {
    if (hasRate(typedRate) && (typedRate !== rate || rateDate !== date)) onRate({ exchangeRateToBase: typedRate, exchangeRateDate: date, exchangeRateSource: "Typed" });
  }, [typedRate, rate, rateDate, date, onRate]);
  const fromRate = hasRate(rate) && amountMinor > 0 ? minorToCurrencyInput(convertToBase(amountMinor, minorUnit, baseMinorUnit, rate), baseMinorUnit) : "";

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} required>{label} ({baseCurrencyCode})</Label>
      <Input
        id={id}
        type="number"
        readOnly={readOnly}
        className={cn("money text-right tabular-nums", readOnly && "bg-surface-muted")}
        value={value || (clearing ? "" : fromRate)}
        onChange={(event) => { setClearing(!event.target.value); onChange(event.target.value); }}
        onBlur={() => {
          setClearing(false);
          if (clearing && !value) onRate({ exchangeRateToBase: "", exchangeRateDate: "", exchangeRateSource: "" });
        }}
        {...fieldErrorProps(id, error ? { type: "validate", message: error } : undefined)}
      />
      {hasRate(rate) && <p className="text-xs text-muted-foreground">1 {currencyCode} = {rateText(rate)} {baseCurrencyCode}{!value && rateDate && rateDate !== date ? ` of ${formatDate(rateDate)}` : ""}</p>}
      <FieldError name={id} message={error} />
    </div>
  );
}

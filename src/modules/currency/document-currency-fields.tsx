"use client";

import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { usePathname } from "next/navigation";
import { useOtherCurrencies } from "@/components/other-currencies-provider";
import { DetourLink } from "@/components/detour-link";
import { businessOfPath } from "@/lib/way-back";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { daysBetweenIso, isDateOnly } from "@/core/dates";
import { formatDate } from "@/core/format";
import { cn } from "@/lib/cn";
import { BANK_RATE_REFERENCE, farFromLastRate, fixedRateOf, hasRate, rateText } from "./rates";

export type DocumentCurrencyOption = {
  code: string;
  name: string;
  minorUnit: number;
  /** False: only for what is in it already (`offeredCurrencies`). */
  offered?: boolean;
};

/** The currencies to choose from, with those that what is on the form has already. */
export const offeredCurrencies = (currencies: DocumentCurrencyOption[], inUse: readonly string[]) =>
  currencies.filter((currency) => currency.offered !== false || inUse.includes(currency.code));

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
 * Central Bank's newest on or before its date, then the dollar's fixed one, and
 * only then another. Money received or paid (`bankRate`) goes by the newest,
 * whoever it is from, also one of a later day when there is no other; a rate
 * typed on such money counts nowhere else.
 */
export function pickAutoExchangeRate(
  rates: readonly DocumentRateOption[],
  currencyCode: string,
  relevantDate: string,
  { baseCurrencyCode, bankRate = false }: { baseCurrencyCode: string; bankRate?: boolean },
): PickedRate | undefined {
  const all = rates
    .filter((rate) => rate.currencyCode === currencyCode)
    .sort((a, b) => b.rateDate.localeCompare(a.rateDate) || (a.source === b.source ? 0 : a.source === "CBUAE" ? -1 : 1));
  const known = all.filter((rate) => rate.rateDate <= relevantDate);
  const fixed = fixedRateOf(currencyCode, baseCurrencyCode);
  const fixedRate = fixed ? { rateToBase: fixed, rateDate: relevantDate, source: "CBUAE" as const } : undefined;
  if (bankRate) return known[0] ?? fixedRate ?? all[0];
  return known.find((rate) => rate.source === "CBUAE") ?? fixedRate ?? known.find((rate) => rate.sourceReference !== BANK_RATE_REFERENCE);
}

/** A rate from the list that is older than this for the document shows its date in the warning colour. */
const OLD_RATE_DAYS = 7;

/** What a bank keeps of the rate it changes money at; more is a slip in the amount. */
const BANK_MARGIN = "0.05";

/** What a form asks this field before it saves. */
export type DocumentCurrencyFieldsHandle = {
  /** False when the typed rate is far from the last known one and the person goes back to it. Asked once per number. */
  confirmRate: () => Promise<boolean>;
};

export function DocumentCurrencyFields({
  ref,
  baseCurrencyCode,
  currencies,
  rates,
  currencyCode,
  exchangeRateToBase,
  exchangeRateDate,
  exchangeRateSource,
  relevantDate,
  disabled = false,
  followsDate = false,
  saved = false,
  lockCurrency = false,
  bankRate = false,
  compact = false,
  rateOnly = false,
  keepRate = false,
  hide,
  onChange,
}: {
  ref?: Ref<DocumentCurrencyFieldsHandle>;
  baseCurrencyCode: string;
  currencies: DocumentCurrencyOption[];
  rates: DocumentRateOption[];
  currencyCode: string;
  exchangeRateToBase: string;
  exchangeRateDate: string;
  exchangeRateSource: string;
  relevantDate: string;
  disabled?: boolean;
  /** A posted invoice (`disabled`) that gets another date is posted again at that day's rate (`rateOfPostedEdit`). */
  followsDate?: boolean;
  /** The record exists already: the rate it came with was asked about when it was saved. */
  saved?: boolean;
  lockCurrency?: boolean;
  /** Money received or paid: the bank's rate, not the Central Bank's. */
  bankRate?: boolean;
  /** One row (label beside a small picker), for the pricing box under the line items. */
  compact?: boolean;
  /** Just the rate: the currency is that of the bank account chosen. */
  rateOnly?: boolean;
  /** A posted receipt or payment: its rate stays while its day does. */
  keepRate?: boolean;
  /** Not shown, because `BankAmountField` (its id) stands for the rate; "all": nor the currency, which is known. The rate is still picked and asked about here. */
  hide?: { field: string; what: "rate" | "all" };
  /** `byHand`: the person chose or typed it, so the form has changed; else the app filled it in. */
  onChange: (field: "currencyCode" | "exchangeRateToBase" | "exchangeRateDate" | "exchangeRateSource", value: string, byHand: boolean) => void;
}) {
  const businessId = businessOfPath(usePathname());
  const otherCurrencies = useOtherCurrencies();
  const foreign = currencyCode !== baseCurrencyCode;
  // Nothing to choose, and nothing to say: everything is in the business's own currency.
  const onlyBase = !foreign && currencies.length < 2;
  const pickedFor = useRef({ relevantDate, bankRate });
  const typed = exchangeRateSource === "Typed";
  const [opened] = useState({ currencyCode, relevantDate, exchangeRateToBase, exchangeRateDate, exchangeRateSource });
  const agreed = useRef(saved && typed ? `${currencyCode} ${exchangeRateToBase}` : "");
  const [question, setQuestion] = useState<{ rate: string; last: PickedRate; answer: (use: boolean) => void } | null>(null);

  const rateFor = useCallback(
    (code: string) => pickAutoExchangeRate(rates, code, relevantDate, { baseCurrencyCode, bankRate }),
    [rates, relevantDate, bankRate, baseCurrencyCode],
  );
  const matchedRate = useMemo(() => (foreign ? rateFor(currencyCode) : undefined), [foreign, rateFor, currencyCode]);

  const setRate = useCallback((rate: PickedRate | undefined, byHand = false) => {
    onChange("exchangeRateToBase", rate?.rateToBase ?? "", byHand);
    onChange("exchangeRateDate", rate?.rateDate ?? "", byHand);
    onChange("exchangeRateSource", rate?.source ?? "", byHand);
  }, [onChange]);

  // The rate follows the document's date, and a newer one that was added since,
  // until somebody types one: that is the rate of the document's own date.
  useEffect(() => {
    // Another date, or VAT put on money moved (its rate is no longer the bank's).
    const changed = pickedFor.current.relevantDate !== relevantDate || pickedFor.current.bankRate !== bankRate;
    pickedFor.current = { relevantDate, bankRate };
    if (!foreign || (disabled && !(followsDate && changed)) || (keepRate && !changed && hasRate(exchangeRateToBase))) return;
    if ((disabled || (keepRate && !typed && currencyCode === opened.currencyCode)) && relevantDate === opened.relevantDate) {
      for (const field of ["exchangeRateToBase", "exchangeRateDate", "exchangeRateSource"] as const) onChange(field, opened[field], false);
      return;
    }
    if (disabled && opened.exchangeRateSource !== "Typed") return setRate(matchedRate);
    if (typed) {
      if (exchangeRateDate !== relevantDate) onChange("exchangeRateDate", relevantDate, false);
      return;
    }
    const known = hasRate(exchangeRateToBase);
    // The Central Bank's goes first, also when it was added or put right since.
    const better = matchedRate && (matchedRate.rateDate > exchangeRateDate
      || (!bankRate && matchedRate.source === "CBUAE" && (exchangeRateSource !== "CBUAE" || matchedRate.rateDate === exchangeRateDate)));
    if (known && !changed && !better) return;
    if (!known && !matchedRate) return;
    if (exchangeRateToBase === matchedRate?.rateToBase && exchangeRateDate === matchedRate.rateDate && exchangeRateSource === matchedRate.source) return;
    setRate(matchedRate);
  }, [disabled, followsDate, keepRate, currencyCode, opened, foreign, typed, relevantDate, bankRate, matchedRate, exchangeRateToBase, exchangeRateDate, exchangeRateSource, onChange, setRate]);

  function typeRate(value: string) {
    onChange("exchangeRateToBase", value, true);
    onChange("exchangeRateDate", relevantDate, true);
    onChange("exchangeRateSource", "Typed", true);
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
    onChange("currencyCode", code, true);
    if (code === baseCurrencyCode) {
      onChange("exchangeRateToBase", "1", false);
      onChange("exchangeRateDate", relevantDate, false);
      onChange("exchangeRateSource", "Base", false);
      return;
    }
    setRate(rateFor(code));
  }

  const missing = foreign && !hasRate(exchangeRateToBase);
  // A posted invoice moved to a day without a rate: it can be typed.
  const locked = disabled && !(followsDate && relevantDate !== opened.relevantDate && (missing || typed) && !matchedRate);
  const old = !typed && isDateOnly(exchangeRateDate) && isDateOnly(relevantDate) && daysBetweenIso(exchangeRateDate, relevantDate) > OLD_RATE_DAYS;

  useImperativeHandle(ref, () => ({
    confirmRate: () => {
      const key = `${currencyCode} ${exchangeRateToBase}`;
      // Before the first rate in the list, the newest of all is the last one known; without any other, a receipt's.
      const last = matchedRate ?? [bankRate, true].map((bank) => pickAutoExchangeRate(rates, currencyCode, "9999-12-31", { baseCurrencyCode, bankRate: bank })).find(Boolean);
      if (locked || !foreign || !typed || !last || agreed.current === key || !farFromLastRate(exchangeRateToBase, last.rateToBase, hide ? BANK_MARGIN : undefined)) return Promise.resolve(true);
      return new Promise((resolve) => setQuestion({
        rate: exchangeRateToBase,
        last,
        answer: (use) => {
          setQuestion(null);
          if (use) agreed.current = key;
          else setTimeout(() => document.getElementById(hide?.field ?? "exchangeRateToBase")?.focus());
          resolve(use);
        },
      }));
    },
  }), [currencyCode, exchangeRateToBase, matchedRate, rates, baseCurrencyCode, bankRate, locked, foreign, typed, hide]);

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
    <div className={onlyBase ? "hidden" : compact ? "space-y-1" : "space-y-1.5"}>
      {hide?.what === "all" || onlyBase ? null : rateOnly ? <Label htmlFor="exchangeRateToBase">Rate</Label> : compact ? (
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
      {foreign && !hide && (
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
              disabled={locked}
              className="h-8 w-24 text-xs tabular-nums"
              value={hasRate(exchangeRateToBase) || typed ? exchangeRateToBase : ""}
              onChange={(event) => typeRate(event.target.value.trim())}
              onBlur={() => { if (typed && !hasRate(exchangeRateToBase)) setRate(matchedRate, true); }}
            />
            <span>{baseCurrencyCode}</span>
            {hasRate(exchangeRateToBase) && exchangeRateDate && exchangeRateDate !== relevantDate ? <span className={cn(old ? "text-warning" : "text-muted-foreground")}>of {formatDate(exchangeRateDate)}</span> : null}
          </div>
        </div>
      )}
      {missing && !locked && !hide && (
        <p className="text-xs text-danger">
          No rate for {currencyCode} on this date yet. Type it here{otherCurrencies && <>, or add it in <DetourLink back="resume" href={`/b/${businessId}/settings/currencies?tab=rates`} className="font-medium underline underline-offset-2">Currencies</DetourLink></>}.
        </p>
      )}
      {question && (
        <ConfirmDialog
          open
          tone="warning"
          title={hide ? `1 ${currencyCode} = ${rateText(question.rate)} ${baseCurrencyCode}?` : `Use ${rateText(question.rate)}?`}
          description={`The last rate was ${rateText(question.last.rateToBase)} (${[question.last.source === "CBUAE" ? "Central Bank" : "", question.last.id ? formatDate(question.last.rateDate) : ""].filter(Boolean).join(", ")}).`}
          confirmLabel={hide ? "Yes" : `Use ${rateText(question.rate)}`}
          cancelLabel="Change it"
          onOpenChange={(open) => { if (!open) question.answer(false); }}
          onConfirm={() => question.answer(true)}
        />
      )}
      <input type="hidden" name="exchangeRateDate" value={exchangeRateDate} readOnly />
      <input type="hidden" name="exchangeRateSource" value={exchangeRateSource} readOnly />
    </div>
  );
}

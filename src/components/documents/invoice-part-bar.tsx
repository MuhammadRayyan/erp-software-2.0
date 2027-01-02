"use client";

import { useEffect, useRef, useState } from "react";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { formatMoney } from "@/core/format";
import { saveAnswer } from "@/lib/action-result";
import { parsePositiveNumber, type OrderInvoiceMode } from "@/modules/documents/engine/order-invoicing-math";
import type { InvoicePart, InvoicePartChoice, InvoicePartOf } from "@/modules/documents/invoice-part";

/** How long after the last key the lines are filled in; leaving the field or Enter does it at once. */
const WAIT_MS = 500;

const problemOf = (mode: OrderInvoiceMode, value: string) => {
  const number = parsePositiveNumber(value);
  if (mode === "percentage" && (number === null || number > 100)) return "Enter a percentage between 0 and 100.";
  if (mode === "amount" && number === null) return "Enter an amount above zero.";
  return "";
};

/**
 * On top of a new invoice made from an order, quote or pro forma: everything
 * that is left, a percentage or an amount of it. The server works out the
 * lines, and the form's lines are replaced by them; they can be changed
 * freely after that. `onBusy`: the lines don't fit the choice yet, so the form
 * can't be saved.
 */
export function InvoicePartBar<Line>({ of, load, onPart, onBusy }: {
  of: InvoicePartOf;
  load: (choice: InvoicePartChoice) => Promise<{ part?: InvoicePart<Line>; error?: string }>;
  onPart: (part: InvoicePart<Line>) => void;
  onBusy: (why: string) => void;
}) {
  const nothingLeft = of.remaining.net <= 0;
  const [mode, setMode] = useState<OrderInvoiceMode | "">(nothingLeft && of.start.mode === "remaining" ? "" : of.start.mode);
  const [value, setValue] = useState(of.start.value);
  const [includesVat, setIncludesVat] = useState(of.start.mode === "amount" ? of.start.amountIncludesVat : of.amountsIncludeTax);
  const [error, setError] = useState("");
  const [above, setAbove] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const asked = useRef(0);
  useEffect(() => () => {
    clearTimeout(timer.current);
    // An answer that is still under way no longer counts.
    asked.current += 1;
  }, []);

  function choose(next: { mode: OrderInvoiceMode; value: string; amountIncludesVat: boolean }, wait = 0) {
    clearTimeout(timer.current);
    const turn = ++asked.current;
    const typed = next.mode !== "remaining";
    const problem = typed && problemOf(next.mode, next.value);
    setAbove(false);
    if (problem) {
      // Said once something is typed; until then only Save says it.
      setError(next.value ? problem : "");
      return onBusy(problem);
    }
    setError("");
    onBusy("The lines are being filled in. Save again in a moment.");
    timer.current = setTimeout(() => {
      void saveAnswer(load({ ...next, amountIncludesVat: next.mode === "amount" && next.amountIncludesVat })).then((answer) => {
        if (turn !== asked.current) return;
        if (!answer.part) {
          const message = answer.error ?? "The lines could not be filled in.";
          setError(message);
          return onBusy(message);
        }
        onPart(answer.part);
        onBusy("");
        setAbove(typed && answer.part.preview.net > of.remaining.net);
      });
    }, wait);
  }
  const now = (change: Partial<{ mode: OrderInvoiceMode; value: string; amountIncludesVat: boolean }>) => ({ mode: (mode || "remaining") as OrderInvoiceMode, value, amountIncludesVat: includesVat, ...change });

  return (
    <section className="form-section space-y-3" aria-label={`How much of the ${of.noun}?`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">How much of the {of.noun}?</h2>
        <p className="text-sm text-muted-foreground">{of.number}: <span className="money">{formatMoney(of.remaining.total, of.currencyCode, of.minorUnit)}</span> left</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedControl<OrderInvoiceMode | "">
          ariaLabel="How much to invoice"
          size="md"
          value={mode}
          onValueChange={(next) => {
            if (!next) return;
            setMode(next);
            setValue("");
            choose(now({ mode: next, value: "" }));
          }}
          options={[
            ...(nothingLeft ? [] : [{ value: "remaining" as const, label: "Everything left" }]),
            { value: "percentage" as const, label: "Percentage" },
            { value: "amount" as const, label: "Amount" },
          ]}
        />
        {(mode === "percentage" || mode === "amount") && (
          <div className="flex items-center gap-2">
            <Input
              id="invoice-part"
              key={mode}
              aria-label={mode === "percentage" ? "Percentage" : `Amount in ${of.currencyCode}`}
              inputMode="decimal"
              autoFocus={!value}
              className={mode === "percentage" ? "w-24" : "w-36"}
              value={value}
              onChange={(event) => { setValue(event.target.value); choose(now({ value: event.target.value }), WAIT_MS); }}
              onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); choose(now({})); } }}
            />
            {mode === "percentage" && <span className="text-sm text-muted-foreground">%</span>}
          </div>
        )}
        {mode === "amount" && <CheckboxField label="Including VAT" checked={includesVat} onCheckedChange={(checked) => { setIncludesVat(checked === true); choose(now({ amountIncludesVat: checked === true })); }} />}
      </div>
      {error && <p className="text-sm text-danger">{error}</p>}
      {above && <p className="text-sm text-warning">This is more than what is left on the {of.noun}.</p>}
    </section>
  );
}

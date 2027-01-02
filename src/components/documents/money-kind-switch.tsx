"use client";

import { useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { CANCEL_TO, RETURN_TO } from "@/lib/way-back";
import { SegmentedControl } from "@/components/ui/segmented-control";

/** The first choice of a new receipt or payment: whose money it is. Kept in the address, so the page loads only what that kind needs. */
export type MoneyKindChoice = {
  label: string;
  param: "from" | "to";
  /** Null: nothing chosen yet. */
  value: string | null;
  options: { value: string; label: string; /** Greyed: shown, but this person may not record it. */ disabled?: boolean }[];
  /** Why some are greyed. */
  hint?: string;
};

/** What was typed so far; it goes along to the other form. What a form has no field for waits in the address for the next one. */
export type MoneyTyped = { date: string; bankAccountId: string; reference: string; amount?: string; currency?: string; /** Typed on the form, not filled in by the app. */ rate?: string; bankAmount?: string; description?: string };

export function MoneyKindSwitch({ choice, typed, onSwitch }: {
  choice: MoneyKindChoice;
  /** Left out while there is no form yet. */
  typed?: () => MoneyTyped;
  /** Runs before the form makes way for the other one. */
  onSwitch?: () => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const [value, setValue] = useState(choice.value);

  function change(next: string) {
    if (next === value) return;
    setValue(next);
    const query = new URLSearchParams({ [choice.param]: next });
    const { date, bankAccountId, amount, currency, rate, bankAmount, reference, description } = typed?.() ?? ({} as Partial<MoneyTyped>);
    for (const [key, text] of Object.entries({ date, bankAccountId, amount, currency, rate, bankAmount, reference, description })) {
      const value = text ?? search.get(key);
      if (value) query.set(key, value);
    }
    for (const key of ["statementLineId", RETURN_TO, CANCEL_TO]) {
      const value = search.get(key);
      if (value) query.set(key, value);
    }
    onSwitch?.();
    router.replace(`${pathname}?${query}`, { scroll: false });
  }

  return (
    <div className="space-y-1.5">
      <div className="text-[13px] font-medium text-foreground">{choice.label}</div>
      <SegmentedControl options={choice.options} value={value} onValueChange={change} ariaLabel={choice.label} size="md" />
      {choice.hint && <p className="text-xs text-muted-foreground">{choice.hint}</p>}
    </div>
  );
}

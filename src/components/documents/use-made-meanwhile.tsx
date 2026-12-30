"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { MadeMeanwhile } from "@/modules/documents/made-meanwhile";

type Fill = NonNullable<MadeMeanwhile<never>["fill"]>;
type SetValue = (name: string, value: unknown, options?: { shouldDirty?: boolean }) => void;

/**
 * A new document whose order, quote or pro forma was used by somebody else, or
 * in another tab, while its form was open. The save says so; from then on the
 * form knows, goes on the order the quote has by now, and offers to fill in
 * what is left. Nothing typed is touched before that is pressed, and saving
 * again keeps it all.
 */
export function useMadeMeanwhile<PartOf = undefined>({ setValue, orderField, setLines, onFilled }: {
  setValue: unknown;
  orderField: string;
  setLines: (lines: never[]) => void;
  onFilled: () => void;
}) {
  const [found, setFound] = useState<MadeMeanwhile<unknown, PartOf> | null>(null);
  const [fill, setFill] = useState<Fill | null>(null);
  const [fills, setFills] = useState(0);
  const set = setValue as SetValue;
  return {
    /** The answer of a refused save; undefined for any other. */
    take(answer: MadeMeanwhile<unknown, PartOf> | undefined) {
      setFill((answer?.fill as Fill | null | undefined) ?? null);
      if (!answer) return;
      setFound((before) => ({ ...answer, order: answer.order ?? before?.order, partOf: answer.partOf ?? before?.partOf }));
      set("known", answer.known);
      if (answer.order) set(orderField, answer.order.id, { shouldDirty: true });
    },
    /** The order made meanwhile, which the form's list doesn't have. */
    order: found?.order,
    /** What is left of it by now, for the bar on top. */
    partOf: found?.partOf,
    /** Changes with every fill: the bar starts anew. */
    fills,
    button: fill && (
      <Button type="button" variant="secondary" size="sm" onClick={() => {
        setLines(fill.lines);
        if (fill.documentDiscountType) {
          set("documentDiscountType", fill.documentDiscountType, { shouldDirty: true });
          set("documentDiscountValue", fill.documentDiscountValue ?? "", { shouldDirty: true });
        }
        if (fill.amountsIncludeTax !== undefined) set("amountsIncludeTax", fill.amountsIncludeTax, { shouldDirty: true });
        setFill(null);
        setFills((count) => count + 1);
        onFilled();
      }}>Fill in what is left</Button>
    ),
  };
}

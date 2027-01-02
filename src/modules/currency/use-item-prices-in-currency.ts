"use client";

import { useEffect, useRef } from "react";
import { itemPriceInput } from "./conversion";

/**
 * Item prices are in the base currency; on a document in another one they are
 * converted at its rate. When the currency or the rate changes, the lines still
 * at their item's price follow; a price somebody typed stays, and so do the
 * prices of text that is put back (`putBackCount` of `useUnfinished`).
 */
export function useItemPricesInCurrency({ putBackCount, minorUnit, rateToBase, lines, setPrice }: {
  putBackCount: number;
  minorUnit: number;
  /** "1" in the base currency; empty while a foreign document has no rate. */
  rateToBase: string;
  /** Each line with its item's own price (null without one) and the price on it now. */
  lines: () => { itemPriceMinor: number | null | undefined; unitPrice: string }[];
  setPrice: (index: number, unitPrice: string) => void;
}) {
  const before = useRef({ minorUnit, rateToBase, putBackCount });
  const latest = useRef({ lines, setPrice });
  useEffect(() => { latest.current = { lines, setPrice }; });
  useEffect(() => {
    const old = before.current;
    if (old.minorUnit === minorUnit && old.rateToBase === rateToBase && old.putBackCount === putBackCount) return;
    before.current = { minorUnit, rateToBase, putBackCount };
    if (old.putBackCount !== putBackCount) return;
    latest.current.lines().forEach(({ itemPriceMinor, unitPrice }, index) => {
      if (itemPriceMinor == null) return;
      const was = itemPriceInput(itemPriceMinor, old.minorUnit, old.rateToBase);
      const now = itemPriceInput(itemPriceMinor, minorUnit, rateToBase);
      if (unitPrice === was && now !== was) latest.current.setPrice(index, now);
    });
  }, [minorUnit, rateToBase, putBackCount]);
}

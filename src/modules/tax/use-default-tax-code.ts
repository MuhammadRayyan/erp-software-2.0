"use client";

import { useEffect, useRef } from "react";
import { defaultTaxCodeId, type TaxDefaults, type TaxParty } from "./default-tax-code";

/**
 * Keeps a new document on the right default tax while its date or party
 * changes: the lines follow as long as none was given another code by hand.
 * Without `defaults` (a saved document) nothing changes, nor when text that was
 * typed before is put back (`putBackCount` of `useUnfinished`): it has its codes.
 */
export function useDefaultTaxCode(
  { putBackCount, defaults, date, party, lineCodes, apply }: { putBackCount: number; defaults: TaxDefaults | undefined; date: string; party: TaxParty; lineCodes: () => string[]; apply: (taxCodeId: string) => void },
) {
  const next = defaults ? defaultTaxCodeId(defaults, date, party) : "";
  const current = useRef(next);
  const putBack = useRef(putBackCount);
  const latest = useRef({ lineCodes, apply });
  useEffect(() => { latest.current = { lineCodes, apply }; });
  useEffect(() => {
    const before = current.current;
    const typedBefore = putBack.current !== putBackCount;
    putBack.current = putBackCount;
    if (!next || next === before) return;
    current.current = next;
    if (typedBefore) return;
    if (latest.current.lineCodes().every((code) => !code || code === before)) latest.current.apply(next);
  }, [next, putBackCount]);
}

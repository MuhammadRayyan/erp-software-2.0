"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { TypedBeside } from "@/hooks/use-save-form";
import type { Unfinished } from "@/hooks/use-unfinished";
import { pricedByHand, typedSince, withTyped } from "@/lib/typed-before";

type Form = { getValues: () => unknown; setValue: unknown; unfinished: Pick<Unfinished, "forget">; beside?: TypedBeside };
export type FillSource = "orderId" | "quoteId" | "invoiceId";

/** Of the address: what a new document is made from, and what a filled-in form no longer needs. */
const REPLACED = ["orderId", "quoteId", "invoiceId", "proformaId", "customerId", "supplierId", "projectId", "made", "fresh", "notice", "resume"];

/** What was typed in a form that another address of it replaces. Only between the two drawings. */
let typedBefore: { fields: Record<string, unknown>; beside: Record<string, unknown> } | null = null;
/** A form that is drawn now takes over what was typed in the one before: its files too. */
export const takesOver = () => typedBefore !== null;

/**
 * Choosing an order or a quote in a new form fills it in as "Convert" on that
 * document does: the same page opens again with it. Only while no line was
 * typed; else the choice is a link and nothing more. All else that was typed
 * comes along (`typedSince`), custom fields included. The page gives the form
 * a `key` of its sources, so that it starts anew.
 */
export function useFillFrom(form: Form, initial: object, enabled: boolean): (source: FillSource, id: string) => void {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const opened = useRef(form);
  useEffect(() => {
    if (!typedBefore) return;
    const { getValues, setValue, beside } = opened.current;
    for (const [name, value] of Object.entries(withTyped(typedBefore.fields, getValues() as Record<string, unknown>))) {
      (setValue as (name: string, value: unknown, options: { shouldDirty: boolean }) => void)(name, value, { shouldDirty: true });
    }
    if (beside && Object.keys(typedBefore.beside).length) beside.restore({ ...beside.values, ...typedBefore.beside });
    const done = setTimeout(() => { typedBefore = null; });
    return () => clearTimeout(done);
  }, []);

  return (source, id) => {
    if (!enabled || !id) return;
    const values = form.getValues() as Record<string, unknown>;
    const started = initial as Record<string, unknown>;
    if (pricedByHand(values, started)) return;
    typedBefore = { fields: typedSince(values, started), beside: typedSince(form.beside?.values ?? {}, opened.current.beside?.values ?? {}) };
    const next = new URLSearchParams(search);
    for (const name of REPLACED) next.delete(name);
    next.set(source, id);
    form.unfinished.forget();
    router.replace(`${pathname}?${next}`, { scroll: false });
  };
}

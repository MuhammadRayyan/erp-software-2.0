"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { Unfinished } from "@/hooks/use-unfinished";

type Line = { itemId?: string; description?: string; quantity?: string; unitPrice?: string; unitCost?: string };
type Form = { getValues: () => unknown; setValue: unknown; unfinished: Pick<Unfinished, "forget"> };
export type FillSource = "orderId" | "quoteId" | "invoiceId";

/** Of the address: what a new document is made from, and what a filled-in form no longer needs. */
const REPLACED = ["orderId", "quoteId", "invoiceId", "proformaId", "customerId", "supplierId", "projectId", "made", "fresh", "notice", "resume"];
/** What was typed before the source was chosen and belongs to the new document itself. */
const KEPT = ["invoiceDate", "date", "dueDate", "expectedDate", "expiryDate", "reference", "subject", "supplierInvoiceNumber", "paymentMeansCode"];

/** What was typed in a form that another address of it replaces. Only between the two drawings. */
let typedBefore: Record<string, unknown> | null = null;

const typed = ({ itemId, description, quantity, unitPrice, unitCost }: Line) => [itemId ?? "", description?.trim() ?? "", quantity ?? "", unitPrice ?? unitCost ?? ""].join("|");
const blank = (line: Line) => !line.itemId && !line.description?.trim() && !Number(line.unitPrice || line.unitCost || 0);

/**
 * Choosing an order or a quote in a new form fills it in as "Convert" on that
 * document does: the same page opens again with it. Only while no line was
 * typed; else the choice is a link and nothing more. Dates, references and
 * the like that were typed before come along. The page gives the form a `key`
 * of its sources (`fillKey`), so that it starts anew.
 */
export function useFillFrom(form: Form, initial: { lines?: unknown }, enabled: boolean): (source: FillSource, id: string) => void {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const setValue = useRef(form.setValue as (name: string, value: unknown, options: { shouldDirty: boolean }) => void);
  useEffect(() => {
    if (!typedBefore) return;
    for (const [name, value] of Object.entries(typedBefore)) setValue.current(name, value, { shouldDirty: true });
    const done = setTimeout(() => { typedBefore = null; });
    return () => clearTimeout(done);
  }, []);

  return (source, id) => {
    if (!enabled || !id) return;
    const values = form.getValues() as Record<string, unknown> & { lines?: Line[] };
    const lines = values.lines ?? [];
    const started = initial as Record<string, unknown> & { lines?: Line[] };
    if (!lines.every(blank) && lines.map(typed).join("\n") !== (started.lines ?? []).map(typed).join("\n")) return;
    typedBefore = Object.fromEntries(KEPT.filter((name) => values[name] && values[name] !== started[name]).map((name) => [name, values[name]]));
    const next = new URLSearchParams(search);
    for (const name of REPLACED) next.delete(name);
    next.set(source, id);
    form.unfinished.forget();
    router.replace(`${pathname}?${next}`, { scroll: false });
  };
}

"use client";

import { useEffect, useMemo, useState } from "react";
import { useWatch, type Control, type FieldValues } from "react-hook-form";
import { draftEInvoiceIssuesAction } from "@/modules/einvoicing/actions";
import type { MissingFrom } from "@/modules/einvoicing/readiness/missing";
import { MissingDetailsLine } from "./missing-details";

type DraftLine = { itemId?: string | null; taxCodeId?: string | null; description?: string | null };

/**
 * One quiet line on the invoice and credit note form (flow finding F7): what
 * the e-invoice would still miss, by name, with links to the records that have
 * it. It asks the server a moment after the customer, a line's item or tax
 * code, or the payment method changes, and again when one comes back to this
 * window. It never blocks saving or posting, and shows nothing when nothing
 * is missing. `active`: e-invoicing is on; while it is off the server is not
 * asked at all.
 */
export function EInvoiceDraftHint<T extends FieldValues>({ businessId, control, active, kind = "invoice", className }: { businessId: string; control: Control<T>; active: boolean; kind?: "invoice" | "credit_note"; className?: string }) {
  const values = useWatch({ control }) as { customerId?: string; invoiceDate?: string; date?: string; currencyCode?: string; paymentMeansCode?: string; lines?: DraftLine[] };
  const date = kind === "invoice" ? values.invoiceDate : values.date;
  const request = useMemo(() => JSON.stringify({
    kind,
    customerId: values.customerId ?? "",
    invoiceDate: date ?? "",
    currencyCode: values.currencyCode ?? "",
    paymentMeansCode: values.paymentMeansCode ?? "",
    lines: (values.lines ?? []).map((line) => ({ itemId: line.itemId || null, taxCodeId: line.taxCodeId || null, description: line.description ? "x" : "" })),
  }), [kind, values.customerId, date, values.currencyCode, values.paymentMeansCode, values.lines]);
  const [missing, setMissing] = useState<MissingFrom[]>([]);

  // Something it lacks may have been filled in on another tab.
  const [asked, askAgain] = useState(0);
  useEffect(() => {
    const onFocus = () => askAgain((count) => count + 1);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  useEffect(() => {
    const payload = JSON.parse(request) as { customerId: string };
    if (!active || !payload.customerId) { setMissing([]); return; }
    let current = true;
    const timer = setTimeout(() => {
      draftEInvoiceIssuesAction(businessId, payload).then((found) => { if (current) setMissing(found); }).catch(() => { if (current) setMissing([]); });
    }, 600);
    return () => { current = false; clearTimeout(timer); };
  }, [active, businessId, request, asked]);

  return <MissingDetailsLine businessId={businessId} missing={missing} back="resume" onPrivate={() => askAgain((count) => count + 1)} className={className} />;
}

"use client";

import { DetourLink } from "@/components/detour-link";
import { useMayOpen } from "@/components/permissions-provider";
import { useEffect, useMemo, useState } from "react";
import { useWatch, type Control, type FieldValues } from "react-hook-form";
import { cn } from "@/lib/cn";
import { draftEInvoiceIssuesAction } from "@/modules/einvoicing/actions";
import type { ReadinessFixTarget } from "@/modules/einvoicing/readiness/rules";
import { FIX_GROUP, fixHref } from "./fix-href";

type Hint = Awaited<ReturnType<typeof draftEInvoiceIssuesAction>>[number];
type DraftLine = { itemId?: string | null; taxCodeId?: string | null; description?: string | null };

/**
 * One quiet line on the invoice form (flow finding F7): what its e-invoice
 * would still miss, with links to the records that fix it. It asks the server
 * a moment after the customer, a line's item or tax code, or the payment method
 * changes. It never blocks saving or posting, and shows nothing when nothing
 * is missing. `active`: e-invoicing is on; while it is off the server is not
 * asked at all.
 */
export function EInvoiceDraftHint<T extends FieldValues>({ businessId, control, active, className }: { businessId: string; control: Control<T>; active: boolean; className?: string }) {
  const values = useWatch({ control }) as { customerId?: string; invoiceDate?: string; currencyCode?: string; paymentMeansCode?: string; lines?: DraftLine[] };
  const request = useMemo(() => JSON.stringify({
    customerId: values.customerId ?? "",
    invoiceDate: values.invoiceDate ?? "",
    currencyCode: values.currencyCode ?? "",
    paymentMeansCode: values.paymentMeansCode ?? "",
    lines: (values.lines ?? []).map((line) => ({ itemId: line.itemId || null, taxCodeId: line.taxCodeId || null, description: line.description ? "x" : "" })),
  }), [values.customerId, values.invoiceDate, values.currencyCode, values.paymentMeansCode, values.lines]);
  const [hints, setHints] = useState<Hint[]>([]);
  const mayOpen = useMayOpen();

  // Something it lacks may have been filled in on another tab.
  const [asked, askAgain] = useState(0);
  useEffect(() => {
    const onFocus = () => askAgain((count) => count + 1);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  useEffect(() => {
    const payload = JSON.parse(request) as { customerId: string };
    if (!active || !payload.customerId) { setHints([]); return; }
    let current = true;
    const timer = setTimeout(() => {
      draftEInvoiceIssuesAction(businessId, payload).then((found) => { if (current) setHints(found); }).catch(() => { if (current) setHints([]); });
    }, 600);
    return () => { current = false; clearTimeout(timer); };
  }, [active, businessId, request, asked]);

  if (!hints.length) return null;
  const hrefOf = (fix: Hint["fix"]) => fixHref(businessId, { target: fix.target as ReadinessFixTarget, id: fix.id }, "");
  const fixes = new Map<string, Hint["fix"]>();
  for (const hint of hints) if (hint.fix.target !== "document" && mayOpen(hrefOf(hint.fix))) fixes.set(`${hint.fix.target}:${hint.fix.id ?? ""}`, hint.fix);
  return (
    <p role="status" className={cn("text-xs text-muted-foreground", className)} title={hints.map((hint) => hint.message).join("\n")}>
      E-invoice: {hints.length === 1 ? hints[0].message : `${hints.length} details missing`}
      {[...fixes.values()].map((fix) => (
        <span key={`${fix.target}:${fix.id ?? ""}`}>
          {" · "}
          <DetourLink back="resume" href={hrefOf(fix)} className="font-medium text-primary hover:underline">
            {FIX_GROUP[fix.target as ReadinessFixTarget].action}
          </DetourLink>
        </span>
      ))}
    </p>
  );
}

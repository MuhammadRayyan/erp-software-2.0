"use client";

import Link from "@/components/ui/link";
import { Callout } from "@/components/ui/callout";
import { useEffect, useState } from "react";
import { getCustomerEInvoiceReadinessAction } from "@/modules/einvoicing/actions";

type Readiness = Awaited<ReturnType<typeof getCustomerEInvoiceReadinessAction>>;

/** Warns on the invoice / credit note form when the chosen customer is missing e-invoice data. */
export function CustomerEInvoiceNotice({ businessId, customerId }: { businessId: string; customerId: string | undefined }) {
  const [state, setState] = useState<{ customerId: string; readiness: Readiness } | null>(null);
  useEffect(() => {
    if (!customerId) return;
    let cancelled = false;
    void getCustomerEInvoiceReadinessAction(businessId, customerId).then((readiness) => {
      if (!cancelled) setState({ customerId, readiness });
    });
    return () => { cancelled = true; };
  }, [businessId, customerId]);
  const readiness = state && state.customerId === customerId ? state.readiness : null;
  if (!customerId || !readiness || !readiness.applicable || readiness.issues.length === 0) return null;
  return (
    <Callout tone="warning" role="status" className="mt-1.5 px-2.5 py-1.5 text-xs">
      <span className="font-medium text-warning">E-invoice data missing for this customer: </span>
      {readiness.issues.map((issue) => issue.message.replace(/^Customer /, "")).join(" · ")}{" "}
      <Link href={`/b/${businessId}/customers/${customerId}/edit`} className="font-medium text-primary hover:underline" target="_blank">Fix customer</Link>
      <span className="text-muted-foreground"> — the invoice can still be posted; its e-invoice will wait as “Needs data”.</span>
    </Callout>
  );
}

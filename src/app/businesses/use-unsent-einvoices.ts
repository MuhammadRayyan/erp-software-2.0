"use client";

import { useEffect, useState } from "react";
import { unsentEInvoiceCountAction } from "./actions";

/**
 * The warning line for a delete confirmation: "3 e-invoices haven't been
 * sent.", loaded when the dialog opens, or null when there are none. The
 * delete itself is never blocked by it.
 */
export function useUnsentEInvoiceWarning(businessId: string, open: boolean): string | null {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!open) return;
    let live = true;
    unsentEInvoiceCountAction(businessId)
      .then((result) => {
        if (live) setCount(result.count ?? 0);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [businessId, open]);
  if (!count) return null;
  return count === 1 ? "1 e-invoice hasn't been sent." : `${count} e-invoices haven't been sent.`;
}

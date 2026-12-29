"use client";

import { useEffect, useState } from "react";
import { formatMoney } from "@/core/format";
import { customerOwesAction } from "./credit-actions";

/**
 * "Owes AED 1,575.00, limit AED 1,000.00." under the customer of a quote,
 * order or invoice, once what they owe (as on their page) is above their
 * credit limit. It never refuses anything, and nothing is asked for a
 * customer without a limit.
 */
export function CreditLimitNote({ businessId, customer, currency }: { businessId: string; customer: { id: string; creditLimitMinor?: number | null } | undefined; currency: string }) {
  const [owes, setOwes] = useState<{ id: string; minor: number } | null>(null);
  const id = customer?.id;
  const limit = customer?.creditLimitMinor ?? null;

  useEffect(() => {
    if (!id || limit === null) return;
    let current = true;
    customerOwesAction(businessId, id).then((minor) => { if (current && minor !== null) setOwes({ id, minor }); }).catch(() => {});
    return () => { current = false; };
  }, [businessId, id, limit]);

  if (limit === null || owes?.id !== id || !owes || owes.minor <= limit) return null;
  return <p role="status" className="money text-xs text-warning">Owes {formatMoney(owes.minor, currency)}, limit {formatMoney(limit, currency)}.</p>;
}

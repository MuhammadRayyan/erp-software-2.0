import { getBusinessTodayIso } from "@/core/format";

/**
 * The word a quote's badge shows: "expired" is worked out from its validity,
 * never stored, so an expired quote can still be accepted and converted, and a
 * later "Valid until" brings it back.
 */
export function quoteStatus(status: string, expiryDate: string | null | undefined): string {
  return status === "sent" && expiryDate && expiryDate < getBusinessTodayIso() ? "expired" : status;
}

/** The same in SQL, on a quote's own columns; today is the UAE's (always four hours ahead of UTC). */
export const quoteStatusSql = (status: string, expiryDate: string) => `CASE WHEN ${status} = 'sent' AND ${expiryDate} <> '' AND ${expiryDate} < date('now', '+4 hours') THEN 'expired' ELSE ${status} END`;

/**
 * Reporting deadline (Ministerial Decision 197/2026, in force 1 Oct 2026):
 * an e-invoice must be issued and reported within 14 business days of the
 * transaction. Business days here are Monday–Friday (the UAE federal week
 * since 2022). Public holidays are not modelled yet, so the computed date is
 * conservative (it can only be earlier than the legal one).
 */
export const REPORTING_BUSINESS_DAYS = 14;

function parseIsoDate(iso: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) throw new Error(`Invalid date ${iso}`);
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

export function addBusinessDays(isoDate: string, businessDays: number): string {
  const date = parseIsoDate(isoDate);
  let remaining = businessDays;
  while (remaining > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    const day = date.getUTCDay();
    if (day !== 0 && day !== 6) remaining -= 1;
  }
  return date.toISOString().slice(0, 10);
}

/** Last day to report a document whose transaction (VAT point) date is `transactionDate`. */
export function reportingDueDate(transactionDate: string): string {
  return addBusinessDays(transactionDate, REPORTING_BUSINESS_DAYS);
}

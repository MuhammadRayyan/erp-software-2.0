import type { DocumentTypeCode } from "./canonical";

/**
 * Reporting deadline: the last day to issue and transmit an e-invoice or
 * e-credit note.
 *
 * - Ministerial Decision 243/2025 Art. 6(5), as amended by MD 197/2026 (in
 *   force 1 Oct 2026): 14 business days from the date of the transaction,
 *   "subject to Clause 4".
 * - Art. 6(4) (not amended): a VAT registrant issues and transmits e-invoices
 *   and e-credit notes "within the timeline prescribed by the VAT Law", which
 *   is 14 calendar days for a tax invoice (VAT Decree-Law Art. 67(1)) and a
 *   tax credit note (Art. 62(2)).
 *
 * So a VAT-registered seller's tax invoices (380) are due 14 calendar days
 * after the date of supply, and its tax credit notes (381) 14 calendar days
 * after the event that requires them (Art. 62(2): one of the situations in
 * Art. 61(1), such as a cancellation, a price change or a return). The app
 * has no separate event date, so a credit note counts from its tax date, else
 * its date, as the proxy for that event. Everything else
 * (commercial invoices and credit notes 480 / 81, sellers not registered for
 * VAT) is due 14 business days after the transaction. Business days are Monday to
 * Friday (the UAE federal week since 2022). Public holidays are not
 * modelled, so a business-day date can be a few days earlier than the legal
 * one, never later; a calendar-day date is not moved off a weekend.
 */
const REPORTING_DAYS = 14;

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

export function addCalendarDays(isoDate: string, days: number): string {
  const date = parseIsoDate(isoDate);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** True when the VAT Law's 14 calendar days apply: a VAT-registered seller's tax invoice or tax credit note. */
export function usesVatLawTimeline(input: { typeCode: DocumentTypeCode; sellerVatRegistered: boolean }) {
  return input.sellerVatRegistered && (input.typeCode === "380" || input.typeCode === "381");
}

/** Last day to report a document whose transaction (date of supply; for a credit note its tax date or date) is `transactionDate`. */
export function reportingDueDate(transactionDate: string, document: { typeCode: DocumentTypeCode; sellerVatRegistered: boolean }): string {
  return usesVatLawTimeline(document)
    ? addCalendarDays(transactionDate, REPORTING_DAYS)
    : addBusinessDays(transactionDate, REPORTING_DAYS);
}

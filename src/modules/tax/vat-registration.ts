/**
 * Whether the business was registered for VAT on `date` (a document's tax
 * date), from Settings → Tax: registered from the effective date, until the
 * deregistration date (that day is no longer registered). Without either date,
 * or without a date to test, today's "VAT registered" answer stands.
 */
export function vatRegisteredOn(
  settings: { vatRegistered: boolean; effectiveDate?: string | null; deregistrationDate?: string | null },
  date: string | null | undefined,
): boolean {
  const from = settings.effectiveDate || null;
  const until = settings.deregistrationDate || null;
  if (!date || (!from && !until)) return settings.vatRegistered;
  if (until) return (!from || date >= from) && date < until;
  // An effective date alone says when a business that is registered today started.
  return settings.vatRegistered && date >= from!;
}

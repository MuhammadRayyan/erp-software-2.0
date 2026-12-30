/** Removes spaces and upper-cases an IBAN as typed ("ae07 0331 ..." → "AE070331..."). */
export function normalizeIban(raw: string | null | undefined): string {
  return (raw ?? "").replace(/\s+/g, "").toUpperCase();
}

/**
 * ISO 13616 check: country code, two check digits, BBAN, and mod-97 = 1.
 * UAE IBANs are 23 characters ("AE" + 2 check digits + 19 digits).
 */
export function isValidIban(raw: string | null | undefined): boolean {
  const iban = normalizeIban(raw);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  if (iban.startsWith("AE") && !/^AE\d{21}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const value = /[A-Z]/.test(char) ? String(char.charCodeAt(0) - 55) : char;
    for (const digit of value) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

/** Groups an IBAN in fours for display ("AE07 0331 2345 …"); a plain account number stays as it is. */
export function formatIban(raw: string | null | undefined): string {
  const iban = normalizeIban(raw);
  return !/^[A-Z]{2}\d{2}/.test(iban) ? iban : iban.replace(/(.{4})(?=.)/g, "$1 ");
}

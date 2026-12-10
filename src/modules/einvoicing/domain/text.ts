/**
 * Text clean-up for the e-invoice snapshot. Anything typed into the app can
 * reach the XML (names, addresses, descriptions, subject, terms), so the
 * snapshot only ever holds text that XML 1.0 can carry and that the readiness
 * rules can judge: a value made only of invisible characters counts as blank.
 */

const XML_ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
/** Whitespace, plus format characters (zero-width space/joiners, BOM, bidi marks) that print as nothing. */
const INVISIBLE = /[\s\p{Cf}]/gu;

/** Multi-line text (descriptions, terms): illegal characters removed, line endings normalised, trimmed. */
export function cleanMultilineText(value: string | null | undefined): string | null {
  const cleaned = (value ?? "").replace(XML_ILLEGAL, "").replace(/\r\n?/g, "\n").trim();
  return isBlankText(cleaned) ? null : cleaned;
}

/** Single-line text (names, address lines, identifiers): as above, with line breaks and tabs as single spaces. */
export function cleanText(value: string | null | undefined): string | null {
  const cleaned = (value ?? "").replace(XML_ILLEGAL, "").replace(/[\t\r\n]+/g, " ").replace(/ {2,}/g, " ").trim();
  return isBlankText(cleaned) ? null : cleaned;
}

/** True when nothing visible remains (empty, spaces, zero-width or bidi characters only). */
export function isBlankText(value: string | null | undefined) {
  return !value || value.replace(INVISIBLE, "") === "";
}

/** The first `max` characters (code points, so an emoji or other surrogate pair is never cut in half). */
export function truncateText(value: string, max: number) {
  const chars = Array.from(value);
  return chars.length <= max ? value : chars.slice(0, max).join("").trimEnd();
}

/** Identifiers (TRN, endpoint, registration numbers, codes): single-line clean-up and no invisible characters inside. */
export function cleanIdentifier(value: string | null | undefined): string | null {
  return cleanText((value ?? "").replace(/\p{Cf}/gu, ""));
}

/** The signs an Arabic keyboard types, and the minus of a copied web page. */
const OTHER_SIGNS: Record<string, string> = { "٫": ".", "٬": ",", "−": "-" };

const THOUSANDS = /^[+-]?[1-9]\d{0,2}(?:,\d{2,3})*,\d{3}(?:\.\d*)?$/;
/** While somebody types "1,500,000" the first comma is gone before the second comes. */
const THOUSANDS_TYPED = /^[+-]?[1-9]\d*(?:,\d{2,3})*,\d{3}(?:\.\d*)?$/;

/**
 * "8,665.25" and "8 665.25" as 8665.25. A comma goes only where it groups
 * thousands (or lakhs, "1,50,000"): "1,50" stays as it is and is refused, it
 * must never become 150.
 */
export function ungroupNumber(value: string, typed = false) {
  const text = value.replace(/\s/g, "");
  return (typed ? THOUSANDS_TYPED : THOUSANDS).test(text) ? text.replaceAll(",", "") : text;
}

/**
 * What somebody types or pastes into a number field, as the app reads it:
 * also "AED 8,665.25" and Arabic digits. What it can't read stays as typed, so
 * that the form refuses it.
 */
export function cleanNumberText(value: string) {
  const text = value
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[٫٬−]/g, (sign) => OTHER_SIGNS[sign])
    .replace(/[\p{L}\p{M}\p{Sc}\u200e\u200f]/gu, "");
  return ungroupNumber(text, true);
}

/**
 * A count (days, digits) once it is typed: "30.00" is 30. "30.5" and "-5" stay
 * and are refused. Not while typing, or "30.00" would pass "30" and end as 300.
 */
export const wholeNumberText = (value: string) => value.replace(/^([+-]?\d+)\.0*$/, "$1");

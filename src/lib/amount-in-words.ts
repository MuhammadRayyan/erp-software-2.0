/**
 * An amount written out in English words, as printed under the total of an
 * invoice or quote: "AED One Thousand Two Hundred Fifty and Fifty Fils Only".
 * Uses the international scale (thousand, million, billion).
 */

const ONES = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
const SCALES = ["", "Thousand", "Million", "Billion", "Trillion"];

/** The minor unit's name for the currencies most used here (fils, cents…). */
const MINOR_UNITS: Record<string, string> = {
  AED: "Fils", SAR: "Halalas", QAR: "Dirhams", OMR: "Baisa", KWD: "Fils", BHD: "Fils", JOD: "Fils", EGP: "Piastres",
  USD: "Cents", EUR: "Cents", GBP: "Pence", INR: "Paise", PKR: "Paisa", CNY: "Fen", JPY: "Sen",
};

function belowThousand(n: number): string {
  const words: string[] = [];
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  if (hundreds) words.push(`${ONES[hundreds]} Hundred`);
  if (rest >= 20) words.push(rest % 10 ? `${TENS[Math.floor(rest / 10)]}-${ONES[rest % 10]}` : TENS[Math.floor(rest / 10)]);
  else if (rest) words.push(ONES[rest]);
  return words.join(" ");
}

/** A whole number in words ("One Thousand Two Hundred Fifty"). */
export function integerToWords(value: number): string {
  let n = Math.floor(Math.abs(value));
  if (n === 0) return ONES[0];
  const groups: string[] = [];
  for (let scale = 0; n > 0 && scale < SCALES.length; scale += 1) {
    const chunk = n % 1000;
    if (chunk) groups.unshift(SCALES[scale] ? `${belowThousand(chunk)} ${SCALES[scale]}` : belowThousand(chunk));
    n = Math.floor(n / 1000);
  }
  return groups.join(" ");
}

/**
 * An amount in minor units (e.g. fils) in words, led by the currency code and
 * ending "Only": "AED Five Thousand and Fifty Fils Only".
 */
export function amountInWords(amountMinor: number, currencyCode: string, minorUnit: number): string {
  const code = currencyCode.toUpperCase();
  const minor = MINOR_UNITS[code] ?? "";
  const factor = 10 ** Math.max(0, minorUnit);
  const absolute = Math.abs(Math.round(amountMinor));
  const whole = Math.floor(absolute / factor);
  const fraction = absolute % factor;
  const sign = amountMinor < 0 ? "Minus " : "";
  let text = `${code} ${sign}${integerToWords(whole)}`;
  if (fraction) text += minor ? ` and ${integerToWords(fraction)} ${minor}` : ` and ${fraction}/${factor}`;
  return `${text} Only`;
}

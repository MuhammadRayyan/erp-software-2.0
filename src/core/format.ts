const BUSINESS_TIME_ZONE = "Asia/Dubai";

// Building an Intl formatter costs far more than using it, and lists format thousands of dates.
const businessDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: BUSINESS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** ISO 4217 currencies without two decimals; every other one has two. */
const knownMinorUnits: Record<string, number> = {
  ...Object.fromEntries(["BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "UYI", "VND", "VUV", "XAF", "XOF", "XPF"].map((code) => [code, 0])),
  ...Object.fromEntries(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"].map((code) => [code, 3])),
};

export function getBusinessDateIso(value: string | Date = new Date()): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return businessDateFormatter.format(date);
}

export function getBusinessTodayIso(): string {
  return getBusinessDateIso(new Date());
}

export function getCurrencyMinorUnit(currency = "AED"): number {
  return knownMinorUnits[currency.toUpperCase()] ?? 2;
}

/**
 * `value` × 10^`exponent` as a plain decimal string with exactly `decimals`
 * fraction digits, rounded half up (away from zero). Exact integer arithmetic,
 * without decimal.js: this module is part of every page's JavaScript.
 * Null when `value` is not a plain number.
 */
function scaleDecimal(value: string | number, exponent: number, decimals: number): string | null {
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(String(value));
  if (!match || !(match[2] || match[3])) return null;
  const [, sign, whole, fraction = "", power = "0"] = match;
  const digits = BigInt(`${whole}${fraction}`);
  // How many of the digits are after the decimal point once scaled.
  const scale = fraction.length - Number(power) - exponent;
  let units: bigint;
  if (scale <= decimals) units = digits * 10n ** BigInt(decimals - scale);
  else {
    const divisor = 10n ** BigInt(scale - decimals);
    units = (digits + divisor / 2n) / divisor;
  }
  const text = units.toString().padStart(decimals + 1, "0");
  const result = decimals ? `${text.slice(0, -decimals)}.${text.slice(-decimals)}` : text;
  return sign === "-" && digits !== 0n ? `-${result}` : result;
}

export function formatMajorMoney(major?: string | number | null, currency = "AED", minorUnit?: number): string {
  const resolvedMinorUnit = minorUnit ?? getCurrencyMinorUnit(currency);
  if (major == null || major === "") {
    return formatMoney(0, currency, resolvedMinorUnit);
  }
  const minor = scaleDecimal(major, resolvedMinorUnit, 0);
  return minor === null ? String(major) : formatMoney(Number(minor), currency, resolvedMinorUnit);
}

/**
 * The canonical minor-units → plain decimal string conversion ("-12.50",
 * "1000", "3.250"): exact arithmetic, always `minorUnit` fraction
 * digits, no grouping or currency code. `minorUnit` wins over `currency`.
 */
export function minorToDecimalString(minor: number = 0, currency = "AED", minorUnit?: number): string {
  const resolvedMinorUnit = minorUnit ?? knownMinorUnits[currency.toUpperCase()] ?? 2;
  return scaleDecimal(minor, -resolvedMinorUnit, resolvedMinorUnit) ?? String(minor);
}

// Cache Intl.NumberFormat instances — construction is expensive and formatters
// are reused across hundreds of table cells per page render.
const moneyFormatterCache = new Map<string, Intl.NumberFormat>();

export function formatMoney(minor?: number | null, currency = "AED", minorUnit = knownMinorUnits[currency?.toUpperCase() ?? "AED"] ?? 2) {
  // Also for -0, which would print as "-AED 0.00".
  if (!minor) minor = 0;
  const key = `${currency}:${minorUnit}`;
  let fmt = moneyFormatterCache.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat("en-AE", {
      style: "currency",
      currency,
      currencyDisplay: "code",
      minimumFractionDigits: minorUnit,
      maximumFractionDigits: minorUnit,
    });
    moneyFormatterCache.set(key, fmt);
  }
  // One division of a whole number: the closest double to the exact amount, as decimal.js gives.
  return fmt.format(minor / 10 ** minorUnit);
}

/** An amount inside a sentence: "AED 3,000.00", with a plain space. */
export const moneyText = (minor: number, currency = "AED", minorUnit?: number) => formatMoney(minor, currency, minorUnit).replaceAll("\u00a0", " ");

/** An amount without its currency ("1,250.00", "-12.500"), where a heading names the currency. */
export function formatAmount(minor: number, currency = "AED", minorUnit?: number): string {
  return formatMoney(minor, currency, minorUnit).replace(currency.toUpperCase(), "").replace(/[\s\u00a0]+/g, "");
}

// Cache Intl.DateTimeFormat instances — same reason as NumberFormat above.
// Keyed by JSON-serialized options so variable option sets get their own formatter.
const dateFormatterCache = new Map<string, Intl.DateTimeFormat>();

const DEFAULT_DATE_OPTIONS: Intl.DateTimeFormatOptions = { day: "2-digit", month: "short", year: "numeric" };

export type DateFormatPattern = "DD/MM/YYYY" | "YYYY-MM-DD" | "MM/DD/YYYY" | "DD MMM YYYY";

export function formatDate(value?: string | null, options?: Intl.DateTimeFormatOptions | DateFormatPattern) {
  if (!value) return "—";

  let date: Date;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    date = new Date(`${value}T00:00:00Z`);
  } else {
    date = new Date(value);
  }
  
  if (Number.isNaN(date.getTime())) {
    return "—";
  }

  if (typeof options === "string") {
    const [year, month, day] = getBusinessDateIso(date).split("-");

    switch (options) {
      case "YYYY-MM-DD":
        return `${year}-${month}-${day}`;
      case "MM/DD/YYYY":
        return `${month}/${day}/${year}`;
      case "DD MMM YYYY":
        return formatDate(value);
      case "DD/MM/YYYY":
      default:
        return `${day}/${month}/${year}`;
    }
  }

  const resolvedOptions = options ?? DEFAULT_DATE_OPTIONS;
  const key = JSON.stringify(resolvedOptions);
  let fmt = dateFormatterCache.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-AE", { ...resolvedOptions, timeZone: BUSINESS_TIME_ZONE });
    dateFormatterCache.set(key, fmt);
  }
  
  return fmt.format(date);
}

export function formatDateTime(value?: string | null) {
  return formatDate(value, { dateStyle: "medium", timeStyle: "short" });
}

export function formatRelativeOpened(value: string | null) {
  if (!value) return "Never opened";
  const date = new Date(value);
  const today = new Date();
  const days = Math.floor((today.getTime() - date.getTime()) / 86_400_000);
  if (days <= 0) return "Last opened today";
  if (days === 1) return "Last opened yesterday";
  return `Last opened ${days} days ago`;
}

export function formatBytes(bytes?: number | null): string {
  if (bytes == null || Number.isNaN(bytes)) return "—";
  if (bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}


/** "1 transaction", "6 transactions": the count with the word in the right number. */
export function countLabel(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

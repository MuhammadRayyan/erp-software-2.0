import { CANCEL_TO, MADE, RESUME, RETURN_TO, SEE } from "@/lib/way-back";

/**
 * What was typed in a form and is not saved yet, kept in the browser tab until
 * it is saved, thrown away or a day old (`useUnfinished`). `base` is what the
 * form opened with, so that only what the person changed is put back.
 */
export type KeptText = { savedAt: number; base: Record<string, unknown>; typed: Record<string, unknown> };

const PREFIX = "erp-draft:";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Parameters that don't make it another form: how it was reached, and values it starts with. */
const SAME_FORM = [RETURN_TO, CANCEL_TO, RESUME, MADE, "notice", SEE, "fresh", "tab", "section", "date", "bankAccountId", "amount", "currency", "reference", "description"];

/**
 * One form, one address: a new invoice, a new invoice from order X and the edit
 * form of invoice Y each keep their own. `name` tells the forms of one page apart.
 */
export function keptTextKey(pathname: string, search: string | URLSearchParams, name = ""): string {
  const params = new URLSearchParams(search);
  for (const key of SAME_FORM) params.delete(key);
  params.sort();
  return `${PREFIX}${pathname}${params.size ? `?${params}` : ""}${name && `#${name}`}`;
}

/** Filled in by the app for the currency and date, never typed: another currency looks its rate up again. */
const RATE = ["exchangeRateToBase", "exchangeRateDate", "exchangeRateSource"];

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * What the form shows once kept text is put back: what the person had changed,
 * and for everything else what the form has now. So continuing after somebody
 * else changed the record keeps both.
 */
export function putBack<T extends Record<string, unknown>>(kept: Pick<KeptText, "base" | "typed">, now: T): T {
  const result: Record<string, unknown> = { ...now };
  for (const [key, value] of Object.entries(kept.typed)) {
    if (!same(value, kept.base[key])) result[key] = RATE.includes(key) && kept.typed.exchangeRateSource !== "Base" ? "" : value;
  }
  return result as T;
}

export function readKeptText(key: string): KeptText | null {
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(key) ?? "null") as Partial<KeptText> | null;
    if (kept?.typed && kept.base && typeof kept.savedAt === "number" && Date.now() - kept.savedAt < MAX_AGE_MS) return kept as KeptText;
    window.sessionStorage.removeItem(key);
  } catch {
    // No storage (private mode), or not ours: nothing kept.
  }
  return null;
}

export function writeKeptText(key: string, kept: KeptText | null): void {
  try {
    if (kept) window.sessionStorage.setItem(key, JSON.stringify(kept));
    else window.sessionStorage.removeItem(key);
  } catch {
    // Storage full or switched off.
  }
}

/** On signing out, or when somebody else signs in: what one person typed is not offered to the next. */
export function forgetKeptText(): void {
  try {
    for (const key of Object.keys(window.sessionStorage)) if (key.startsWith(PREFIX)) window.sessionStorage.removeItem(key);
  } catch {
    // Nothing kept.
  }
}

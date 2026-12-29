/**
 * Puts what somebody typed back on a form whose record was changed meanwhile:
 * three versions of the same values, `base` (what the form opened with),
 * `typed` and `now`. A value only one side changed is taken from that side,
 * down to the single cell of a line. Where both changed the same thing one of
 * them has to give way, and that is always named (`clashes`).
 */
type Values = Record<string, unknown>;
type Path = (string | number)[];
/** Who gives way where both changed the same thing. */
export type Keep = "now" | "typed";
/** Something both sides changed. `gone`: a row that is not in the form now. */
export type Clash = { path: Path; gone?: boolean };
export type Merged<T> = { values: T; clashes: Clash[] };

/** Values that mean something only together. */
const RATE = ["exchangeRateToBase", "exchangeRateDate", "exchangeRateSource"];
const TOGETHER = [
  ["discountType", "discountValue"],
  ["documentDiscountType", "documentDiscountValue"],
  ["debit", "credit"],
  ["columns", "rows"],
];
/** What a row is about: when that differs, the rest of the row belongs to something else. */
const ABOUT = ["itemId", "type", "unitId"];

const isBlank = (value: unknown) => value === undefined || value === null || value === "";
/** An object with fields. Formatted text ("doc") is one value, never merged inside. */
const isFields = (value: unknown): value is Values => typeof value === "object" && value !== null && !Array.isArray(value) && (value as Values).type !== "doc";
/** 1.50 is 1.5; a code like 0150 stays a text. */
const plain = (value: unknown) => (typeof value === "string" && /^-?\d+\.\d+$/.test(value) ? value.replace(/\.?0+$/, "") : value);

export function same(a: unknown, b: unknown): boolean {
  if (a === b || (isBlank(a) && isBlank(b))) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return plain(a) === plain(b);
  if (Array.isArray(a) !== Array.isArray(b) || (Array.isArray(a) && a.length !== (b as unknown[]).length)) return false;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) => same((a as Values)[key], (b as Values)[key]));
}

class Merge {
  clashes: Clash[] = [];
  constructor(private keep: Keep) {}

  value(base: unknown, typed: unknown, now: unknown, path: Path, inRow = false): unknown {
    if (same(typed, base) || same(typed, now)) return now;
    if (same(now, base)) return typed;
    if (isFields(typed) && isFields(now)) return this.fields(isFields(base) ? base : {}, typed, now, path, inRow);
    if (!inRow && Array.isArray(typed) && Array.isArray(now)) {
      const all = [...typed, ...now, ...(Array.isArray(base) ? base : [])];
      if (all.every(isFields)) return this.rows((base ?? []) as Values[], typed, now, path);
      if (all.every((entry) => typeof entry !== "object")) return this.choices((base ?? []) as unknown[], typed, now);
    }
    return this.clash(typed, now, path);
  }

  private clash<T>(typed: T, now: T, path: Path, gone = false): T {
    this.clashes.push({ path, ...(gone && { gone }) });
    return this.keep === "typed" ? typed : now;
  }

  fields(base: Values, typed: Values, now: Values, path: Path, inRow: boolean): Values {
    const result: Values = { ...now };
    const done = new Set<string>();
    for (const key of Object.keys({ ...now, ...typed })) {
      if (done.has(key)) continue;
      const group = key === "currencyCode" || RATE.includes(key) ? ["currencyCode", ...RATE] : TOGETHER.find((keys) => keys.includes(key) && keys.every((other) => other in typed && other in now));
      if (!group) result[key] = this.value(base[key], typed[key], now[key], [...path, key], inRow);
      else {
        const of = (values: Values) => Object.fromEntries(group.filter((other) => other in values).map((other) => [other, values[other]]));
        Object.assign(result, group[0] === "currencyCode" ? this.currency(of(base), of(typed), of(now), path) : this.together(of(base), of(typed), of(now), [...path, group[0]]));
        for (const other of group) done.add(other);
      }
    }
    return result;
  }

  private together(base: Values, typed: Values, now: Values, path: Path): Values {
    if (same(typed, base) || same(typed, now)) return now;
    return same(now, base) ? typed : this.clash(typed, now, path);
  }

  /** A rate the app filled in for the currency and the date is looked up again when it is put back with its currency; one somebody typed ("Typed") is kept like any other field. */
  private currency(base: Values, typed: Values, now: Values, path: Path): Values {
    if (same(typed, base) || same(typed, now)) return now;
    const both = !same(typed.currencyCode, base.currencyCode) && !same(now.currencyCode, base.currencyCode) && !same(typed.currencyCode, now.currencyCode);
    const mine = both ? this.clash(typed, now, [...path, "currencyCode"]) === typed : !same(typed.currencyCode, base.currencyCode) || same(now, base);
    const typedRate = typed.exchangeRateSource === "Typed" && same(typed.currencyCode, now.currencyCode) && !same(typed.exchangeRateToBase, base.exchangeRateToBase);
    if (!mine && typedRate && !same(typed.exchangeRateToBase, now.exchangeRateToBase)) return this.clash(typed, now, [...path, "exchangeRateToBase"]);
    if (!mine) return now;
    return typed.exchangeRateSource === "Base" || typed.exchangeRateSource === "Typed" ? typed : { ...typed, ...Object.fromEntries(RATE.filter((key) => key in typed).map((key) => [key, ""])) };
  }

  /** Things ticked in a list: each one by itself. */
  private choices(base: unknown[], typed: unknown[], now: unknown[]): unknown[] {
    return [...now.filter((entry) => typed.includes(entry) || !base.includes(entry)), ...typed.filter((entry) => !base.includes(entry) && !now.includes(entry))];
  }

  private rows(base: Values[], typed: Values[], now: Values[], path: Path): Values[] {
    const typedOf = pairRows(base, typed);
    const nowOf = pairRows(base, now);
    // One name per row: "b2" for the third the form opened with, "t0" and "n0" for rows added since.
    const names = (side: Values[], of: number[], added: string) => side.map((_, index) => (of.includes(index) ? `b${of.indexOf(index)}` : `${added}${index}`));
    const typedNames = names(typed, typedOf, "t");
    const nowNames = names(now, nowOf, "n");
    const found = new Map<string, Values>();
    const clashes: { name: string; at: number; path: Path; gone?: boolean }[] = [];

    base.forEach((before, index) => {
      const mine = typed[typedOf[index]] as Values | undefined;
      const theirs = now[nowOf[index]] as Values | undefined;
      const name = `b${index}`;
      const clashed = (own: Path = [], gone = false) => clashes.push({ name, at: gone ? index : 0, path: own, ...(gone && { gone }) });
      let row: Values | undefined;
      if (mine && theirs) {
        const both = !same(mine, before) && !same(theirs, before) && !same(mine, theirs);
        if (both && ABOUT.some((key) => !same(mine[key], theirs[key]))) {
          clashed();
          row = this.keep === "typed" ? mine : theirs;
        } else {
          const inside = new Merge(this.keep);
          row = inside.value(before, mine, theirs, [], true) as Values;
          for (const clash of inside.clashes) clashed(clash.path);
        }
      } else if (mine ?? theirs) {
        // Taken out on one side: it stays out, unless the other side changed it.
        const left = (mine ?? theirs)!;
        if (!same(left, before)) {
          const stays = Boolean(mine) === (this.keep === "typed");
          clashed([], !stays);
          if (stays) row = left;
        }
      }
      if (row) found.set(name, row);
    });
    typed.forEach((row, index) => {
      if (typedNames[index] !== `t${index}`) return;
      // The same new row on both sides is one row.
      const twin = now.findIndex((other, at) => nowNames[at] === `n${at}` && !typedNames.includes(`n${at}`) && same(other, row));
      if (twin >= 0) typedNames[index] = `n${twin}`;
      else found.set(typedNames[index], row);
    });
    now.forEach((row, index) => { if (nowNames[index] === `n${index}`) found.set(nowNames[index], row); });

    // The order there is now, unless rows were moved while typing; the other side's new rows follow the row they followed there.
    const kept = typedNames.filter((name) => name.startsWith("b")).map((name) => Number(name.slice(1)));
    const moved = kept.some((index, place) => place > 0 && index < kept[place - 1]);
    const [order, others] = moved ? [[...typedNames], nowNames] : [[...nowNames], typedNames];
    others.forEach((name, index) => {
      if (!order.includes(name)) order.splice(index === 0 ? 0 : order.indexOf(others[index - 1]) + 1, 0, name);
    });
    const shown = order.filter((name) => found.has(name));
    for (const { name, at, path: own, gone } of clashes) this.clashes.push({ path: [...path, gone ? at : shown.indexOf(name), ...own], ...(gone && { gone }) });
    return shown.map((name) => found.get(name)!);
  }
}

/** For each row of `base` the place of the same row in `side`, or -1: by its id if rows have one, otherwise an equal row, the most alike one, or the one in its place. */
function pairRows(base: Values[], side: Values[]): number[] {
  if ([...base, ...side].every((row) => typeof row.id === "string" && row.id)) return base.map((row) => side.findIndex((other) => other.id === row.id));
  const pairs = base.map(() => -1);
  const free = new Set(side.keys());
  const pair = (from: number, to: number) => {
    pairs[from] = to;
    free.delete(to);
  };
  const nearest = (from: number) => [...free].sort((a, b) => Math.abs(a - from) - Math.abs(b - from));
  base.forEach((row, from) => {
    const to = nearest(from).find((index) => same(side[index], row));
    if (to !== undefined) pair(from, to);
  });
  // A changed row is found between the rows around it, so that a new row is never taken for one that was taken out elsewhere.
  const fits = (from: number, to: number) => pairs.every((other, index) => other < 0 || (index < from) === (other < to));
  const alike = base.flatMap((row, from) => (pairs[from] >= 0 ? [] : [...free].map((to) => ({ from, to, score: likeness(row, side[to]) }))))
    .filter(({ score }) => score >= 0.5)
    .sort((a, b) => b.score - a.score || Math.abs(a.from - a.to) - Math.abs(b.from - b.to));
  for (const { from, to } of alike) if (pairs[from] < 0 && free.has(to) && fits(from, to)) pair(from, to);
  if (base.length === side.length) base.forEach((_, index) => { if (pairs[index] < 0 && free.has(index) && fits(index, index)) pair(index, index); });
  return pairs;
}

/** How much of two rows is the same, of what either has filled in: 0 to 1. */
function likeness(a: Values, b: Values): number {
  const filled = Object.keys({ ...a, ...b }).filter((key) => !isBlank(a[key]) || !isBlank(b[key]));
  return filled.length ? filled.filter((key) => same(a[key], b[key])).length / filled.length : 1;
}

/** `keep`: who gives way where both changed the same thing. The form's present values otherwise win over what it opened with. */
export function mergeTyped<T extends Values>({ base, typed }: { base: Values; typed: Values }, now: T, keep: Keep = "now"): Merged<T> {
  const merge = new Merge(keep);
  const values = merge.fields(base, typed, now, [], false) as T;
  return { values, clashes: merge.clashes };
}

const WORDS: Record<string, string> = {
  lines: "Line", payItems: "Pay item", documents: "Document", contentSections: "Section", termsSections: "Terms", entries: "Opening balance", allocations: "Amounts per document",
  discountType: "discount", documentDiscountType: "Discount on total", debit: "amount", columns: "table", body: "text", currencyCode: "Currency", exchangeRateToBase: "Rate",
};
const inWords = (key: string) => WORDS[key] ?? key.replace(/Id$/, "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What the person calls it: "Line 2 unit price". `labelOf`: the label a field has on the screen, if it is there. */
export function clashName({ path, gone }: Clash, labelOf: (key: string) => string | undefined = () => undefined): string {
  const [first] = path;
  if (path.length === 1) return labelOf(String(first)) ?? (String(first).startsWith("beside:") ? "Custom field" : capital(inWords(String(first))));
  // Ids (of an account, a custom field) say nothing.
  const words = path.filter((part) => typeof part === "number" || /^[a-z]+$/i.test(part)).map((part) => (typeof part === "number" ? String(part + 1) : inWords(part)));
  return `${capital(words.join(" "))}${gone ? " (removed)" : ""}`;
}

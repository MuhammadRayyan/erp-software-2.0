/** What a change of a setting is told as in the activity log: "Prefix: INV- → SI-; Export: no → yes". */
export type SettingChange = { label: string; from: unknown; to: unknown };

const words = (value: unknown): string => {
  if (typeof value === "boolean") return value ? "yes" : "no";
  const text = value == null ? "" : String(value).replace(/\s+/g, " ").trim();
  return !text ? "empty" : text.length > 80 ? `${text.slice(0, 79)}…` : text;
};

/** Nothing and empty are the same; the order of the list is kept. */
export const onlyChanged = (changes: SettingChange[]) => changes.filter(({ from, to }) => (from ?? "") !== (to ?? ""));

/** The changes in words, or "" when nothing changed. Of more than `most`, the rest is counted; `details` of the entry holds them all. */
export function whatChanged(changes: SettingChange[], most = 6): string {
  const real = onlyChanged(changes);
  const shown = real.slice(0, most).map(({ label, from, to }) => `${label}: ${words(from)} → ${words(to)}`);
  return [...shown, ...(real.length > most ? [`and ${real.length - most} more`] : [])].join("; ");
}

/** "salesQuotePrefix" and "sales_quote_prefix" as "Sales quote prefix". */
const labelOf = (key: string) => {
  const text = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replaceAll("_", " ").toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** What differs between two records of settings, also inside of them, named from their keys. A list or text of more than a line is only said to have changed. */
export function recordChanges(before: Record<string, unknown>, after: Record<string, unknown>, path = ""): SettingChange[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((key): SettingChange[] => {
    const [from, to] = [before[key], after[key]];
    const label = path ? `${path}, ${labelOf(key).toLowerCase()}` : labelOf(key);
    const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
    if (isRecord(from) || isRecord(to)) return recordChanges(isRecord(from) ? from : {}, isRecord(to) ? to : {}, label);
    if (Array.isArray(from) || Array.isArray(to)) return JSON.stringify(from ?? []) === JSON.stringify(to ?? []) ? [] : [{ label, from: "before", to: "changed" }];
    return onlyChanged([{ label, from, to }]);
  });
}

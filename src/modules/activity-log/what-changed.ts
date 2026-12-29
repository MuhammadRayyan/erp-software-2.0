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

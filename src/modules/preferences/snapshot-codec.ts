import type { ColumnVisibility } from "@/components/use-column-visibility";
import { parseSavedColumnChoices } from "@/components/column-chooser-model";

/**
 * Decode the flat `Record<string,string>` returned by the preferences
 * service into saved column choices per storage key. Stored values are JSON
 * strings: `true`/`false` per column id plus, for list tables, the column
 * order under `$order` (`{"due_date":false,"$order":["number","date",…]}`).
 * Maps saved before ordering existed hold only the booleans. Malformed
 * payloads are skipped so the caller's component defaults take over.
 *
 * The `cols.` prefix groups every column-choice preference under one
 * family; future preference families (e.g. `range.` for date ranges) can
 * sit alongside without colliding.
 */
export function decodeColumnSnapshots(
  preferences: Record<string, string>,
): Record<string, ColumnVisibility> {
  const out: Record<string, ColumnVisibility> = {};
  for (const [key, value] of Object.entries(preferences)) {
    if (!key.startsWith("cols.")) continue;
    const storageKey = key.slice("cols.".length);
    try {
      const saved = parseSavedColumnChoices(JSON.parse(value));
      if (saved) out[storageKey] = saved;
    } catch {
      // Skip malformed entries — caller falls back to component defaults.
    }
  }
  return out;
}

export type { ColumnVisibility };

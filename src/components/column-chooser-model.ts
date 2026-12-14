/**
 * Pure helpers behind the list "Columns" chooser: which entries a table's
 * column definitions give, how saved choices (visibility and order) apply to
 * them, and how a new order is saved. No React here, so it is unit-tested
 * directly (tests/unit/column-chooser-model.test.ts).
 */

/** Key of the saved column order inside a list's saved column choices. */
export const COLUMN_ORDER_KEY = "$order";

/**
 * A list's saved column choices, as stored under `cols.<storageKey>` (server)
 * and `uaemanager.cols.<businessId>.<storageKey>` (browser): `false`/`true`
 * per column id the user changed, plus the column order under `$order`.
 * Maps saved before ordering existed hold only the booleans.
 */
export type SavedColumnChoices = { [column: string]: boolean | string[] | undefined; $order?: string[] };

/** Columns that are never listed in the chooser and keep their place at the table's edges. */
const UTILITY_COLUMN_IDS = new Set(["select", "actions"]);

/** The bits of a TanStack column definition the chooser reads. */
export type ChooserColumnDef = {
  id?: string;
  accessorKey?: unknown;
  header?: unknown;
  enableHiding?: boolean;
  meta?: unknown;
};

/** Optional column `meta` fields the chooser understands. */
export type ColumnChooserMeta = {
  /** Name in the chooser when the header is not plain text (or should read differently). */
  label?: string;
  /** Start hidden until the user turns the column on. */
  defaultHidden?: boolean;
  /** `false`: leave the column out of the chooser and keep it at its edge (like row checkboxes and actions). */
  chooser?: false;
};

export type ColumnChooserEntry = {
  id: string;
  label: string;
  /** Always shown: the column that names the record (`enableHiding: false`). */
  locked: boolean;
  defaultVisible: boolean;
};

export type ColumnChooserLayout = {
  /** Columns listed in the chooser, in default order. */
  entries: ColumnChooserEntry[];
  /** Utility columns before the first listed column (row checkboxes). */
  leading: string[];
  /** Utility columns after it (row actions). */
  trailing: string[];
};

/** Same id rule as TanStack Table: `id`, else `accessorKey` with dots as underscores, else a text header. */
export function columnIdOf(def: ChooserColumnDef): string | undefined {
  if (def.id) return def.id;
  if (def.accessorKey !== undefined) return String(def.accessorKey).replaceAll(".", "_");
  return typeof def.header === "string" ? def.header : undefined;
}

function metaOf(def: ChooserColumnDef): ColumnChooserMeta {
  return (def.meta && typeof def.meta === "object" ? def.meta : {}) as ColumnChooserMeta;
}

/**
 * Chooser entries straight from a table's column definitions, so a column
 * added to the table is in the chooser without any other change. Columns
 * with `enableHiding: false` (the document number or name that opens the
 * record) are listed but always shown.
 */
export function chooserLayoutFor(columns: readonly ChooserColumnDef[]): ColumnChooserLayout {
  const entries: ColumnChooserEntry[] = [];
  const leading: string[] = [];
  const trailing: string[] = [];
  for (const def of columns) {
    const id = columnIdOf(def);
    if (!id) continue;
    const meta = metaOf(def);
    if (UTILITY_COLUMN_IDS.has(id) || meta.chooser === false) {
      (entries.length === 0 ? leading : trailing).push(id);
      continue;
    }
    entries.push({
      id,
      label: meta.label ?? (typeof def.header === "string" ? def.header : id),
      locked: def.enableHiding === false,
      defaultVisible: !meta.defaultHidden,
    });
  }
  return { entries, leading, trailing };
}

/** The saved order, if any, as a list of ids. */
export function savedOrderOf(saved: SavedColumnChoices | undefined): string[] | undefined {
  const order = saved?.[COLUMN_ORDER_KEY];
  return Array.isArray(order) ? order.filter((id): id is string => typeof id === "string") : undefined;
}

/**
 * The listed columns in display order. Saved ids come first in their saved
 * order; a column the saved order does not know (added since) goes right
 * after the column it follows by default, so it shows up where it was meant
 * to be rather than at the end.
 */
export function resolveColumnOrder(defaultOrder: readonly string[], saved: readonly string[] | undefined): string[] {
  if (!saved?.length) return [...defaultOrder];
  const known = new Set(defaultOrder);
  const result = saved.filter((id, index) => known.has(id) && saved.indexOf(id) === index);
  const placed = new Set(result);
  defaultOrder.forEach((id, index) => {
    if (placed.has(id)) return;
    let at = 0;
    for (let previous = index - 1; previous >= 0; previous -= 1) {
      const position = result.indexOf(defaultOrder[previous]);
      if (position !== -1) {
        at = position + 1;
        break;
      }
    }
    result.splice(at, 0, id);
    placed.add(id);
  });
  return result;
}

/**
 * The order to save after the user reorders. Ids from the previous saved
 * order that this table does not show right now (a custom field that is not
 * loaded, a column only some businesses have) keep their place after the
 * column they followed, so they are not forgotten.
 */
export function mergeSavedOrder(previous: readonly string[] | undefined, next: readonly string[]): string[] {
  const result = [...next];
  if (!previous?.length) return result;
  const present = new Set(next);
  previous.forEach((id, index) => {
    if (present.has(id)) return;
    let at = 0;
    for (let before = index - 1; before >= 0; before -= 1) {
      const position = result.indexOf(previous[before]);
      if (position !== -1) {
        at = position + 1;
        break;
      }
    }
    result.splice(at, 0, id);
    present.add(id);
  });
  return result;
}

/** Moves one id to a new index (clamped), returning a new array. */
export function moveColumn(order: readonly string[], id: string, toIndex: number): string[] {
  const from = order.indexOf(id);
  if (from === -1) return [...order];
  const result = [...order];
  result.splice(from, 1);
  const target = Math.max(0, Math.min(result.length, toIndex));
  result.splice(target, 0, id);
  return result;
}

/** Whether each listed column is shown: locked ones always, others as saved, else their default. */
export function resolveColumnVisibility(entries: readonly ColumnChooserEntry[], saved: SavedColumnChoices | undefined): Record<string, boolean> {
  const visibility: Record<string, boolean> = {};
  for (const entry of entries) {
    const choice = saved?.[entry.id];
    visibility[entry.id] = entry.locked ? true : typeof choice === "boolean" ? choice : entry.defaultVisible;
  }
  return visibility;
}

/** True when the shown columns and their order are the defaults (nothing to reset). */
export function isDefaultColumnLayout(entries: readonly ColumnChooserEntry[], visibility: Record<string, boolean>, order: readonly string[]): boolean {
  return (
    entries.every((entry) => visibility[entry.id] === (entry.locked || entry.defaultVisible)) &&
    entries.every((entry, index) => order[index] === entry.id)
  );
}

/** Reads saved choices from parsed JSON: booleans per column and the order; anything else is dropped. */
export function parseSavedColumnChoices(parsed: unknown): SavedColumnChoices | undefined {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const saved: SavedColumnChoices = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (key === COLUMN_ORDER_KEY) {
      if (Array.isArray(value)) saved[COLUMN_ORDER_KEY] = value.filter((id): id is string => typeof id === "string");
    } else if (typeof value === "boolean") {
      saved[key] = value;
    }
  }
  return saved;
}

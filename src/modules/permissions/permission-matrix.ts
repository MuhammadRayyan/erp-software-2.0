import {
  getAvailableActionsForModule,
  type ActionKey,
  type ModuleCapabilities,
  type ModuleKey,
} from "@/core/permissions/module-access";

/**
 * Pure rules behind the permissions table (rows = modules, columns = rights).
 * Shared by the editor and its tests; no React, no server imports.
 *
 * - "Post" is one column for post and approve: the server treats them as the
 *   same right (`hasPermission` / `hasActionPermission`), so ticking it sets
 *   whichever of the two the module defines and unticking clears both.
 * - Any right needs View: ticking one ticks View, unticking View clears the row.
 * - Actions outside the columns (e-invoicing's Submit and Configure) are
 *   "extra" rights shown under their module's row.
 */

export const PERMISSION_COLUMNS = ["view", "create", "edit", "delete", "approve", "export"] as const;
export type PermissionColumn = (typeof PERMISSION_COLUMNS)[number];

const APPROVE_ACTIONS: readonly ActionKey[] = ["post", "approve"];

/** Headings the table groups its rows under; a heading with no allowed module is dropped. */
export const PERMISSION_GROUPS: { label: string; modules: readonly ModuleKey[] }[] = [
  { label: "Selling", modules: ["sales", "einvoicing"] },
  { label: "Buying", modules: ["purchases"] },
  { label: "Money", modules: ["banking"] },
  { label: "Stock and projects", modules: ["inventory", "projects"] },
  { label: "Accounting and reports", modules: ["accounting", "reports"] },
  { label: "People", modules: ["payroll"] },
  { label: "Administration", modules: ["settings"] },
];

export function groupModules(modules: readonly ModuleKey[]) {
  const grouped = PERMISSION_GROUPS.map((g) => ({ label: g.label, modules: g.modules.filter((m) => modules.includes(m)) }));
  // A module missing from the map above still gets a row rather than vanishing.
  const known = new Set(PERMISSION_GROUPS.flatMap((g) => g.modules));
  const rest = modules.filter((m) => !known.has(m));
  if (rest.length > 0) grouped.push({ label: "Other", modules: rest });
  return grouped.filter((g) => g.modules.length > 0);
}

/** The module's actions behind one column (empty when the module has no such right). */
export function columnActions(mod: ModuleKey, column: PermissionColumn): ActionKey[] {
  const available = getAvailableActionsForModule(mod);
  if (column === "approve") return available.filter((a) => APPROVE_ACTIONS.includes(a));
  return available.includes(column) ? [column] : [];
}

/** Module actions that have no column (e-invoicing's submit and configure). */
export function extraActions(mod: ModuleKey): ActionKey[] {
  return getAvailableActionsForModule(mod).filter((a) => !PERMISSION_COLUMNS.includes(a as PermissionColumn) && !APPROVE_ACTIONS.includes(a));
}

/**
 * A module's stored actions in a clean form: wildcards expanded, post/approve
 * mapped to the one the module defines, unknown actions dropped, View added when
 * anything else is on, in the module's own order.
 */
export function normalizeRow(mod: ModuleKey, actions: readonly ActionKey[] | undefined): ActionKey[] {
  const available = getAvailableActionsForModule(mod);
  const current = actions ?? [];
  if (current.includes("*") || current.includes("all")) return [...available];
  const on = new Set<ActionKey>();
  for (const action of current) {
    if (available.includes(action)) on.add(action);
    else if (APPROVE_ACTIONS.includes(action)) for (const a of available) if (APPROVE_ACTIONS.includes(a)) on.add(a);
  }
  if (on.size > 0 && available.includes("view")) on.add("view");
  return available.filter((a) => on.has(a));
}

function setActions(mod: ModuleKey, actions: readonly ActionKey[] | undefined, targets: readonly ActionKey[], on: boolean): ActionKey[] {
  if (targets.length === 0) return normalizeRow(mod, actions);
  const current = normalizeRow(mod, actions);
  if (on) return normalizeRow(mod, [...current, ...targets]);
  // Without View nothing else is usable, so clearing View clears the row.
  if (targets.includes("view")) return [];
  return current.filter((a) => !targets.includes(a));
}

export function isColumnOn(mod: ModuleKey, actions: readonly ActionKey[] | undefined, column: PermissionColumn): boolean {
  const targets = columnActions(mod, column);
  const row = normalizeRow(mod, actions);
  return targets.some((a) => row.includes(a));
}

export function setColumn(mod: ModuleKey, actions: readonly ActionKey[] | undefined, column: PermissionColumn, on: boolean): ActionKey[] {
  return setActions(mod, actions, columnActions(mod, column), on);
}

export function isExtraOn(mod: ModuleKey, actions: readonly ActionKey[] | undefined, action: ActionKey): boolean {
  return normalizeRow(mod, actions).includes(action);
}

export function setExtra(mod: ModuleKey, actions: readonly ActionKey[] | undefined, action: ActionKey, on: boolean): ActionKey[] {
  return setActions(mod, actions, extraActions(mod).includes(action) ? [action] : [], on);
}

type CheckState = boolean | "indeterminate";

function stateOf(flags: boolean[]): CheckState {
  const on = flags.filter(Boolean).length;
  return on === 0 ? false : on === flags.length ? true : "indeterminate";
}

/** The rights a module has: one per column it has, plus its extra actions. */
function rowFlags(mod: ModuleKey, actions: readonly ActionKey[] | undefined): boolean[] {
  return [
    ...PERMISSION_COLUMNS.filter((c) => columnActions(mod, c).length > 0).map((c) => isColumnOn(mod, actions, c)),
    ...extraActions(mod).map((a) => isExtraOn(mod, actions, a)),
  ];
}

/** "Full access" for one module: ticked, part-ticked or empty. */
export function rowState(mod: ModuleKey, actions: readonly ActionKey[] | undefined): CheckState {
  return stateOf(rowFlags(mod, actions));
}

export function setRow(mod: ModuleKey, on: boolean): ActionKey[] {
  return on ? [...getAvailableActionsForModule(mod)] : [];
}

/** Modules (of those shown) that have the column. */
export function modulesWithColumn(modules: readonly ModuleKey[], column: PermissionColumn): ModuleKey[] {
  return modules.filter((m) => columnActions(m, column).length > 0);
}

/** A column header's tick across the shown modules; null when no shown module has it. */
export function columnState(value: ModuleCapabilities, modules: readonly ModuleKey[], column: PermissionColumn): CheckState | null {
  const rows = modulesWithColumn(modules, column);
  if (rows.length === 0) return null;
  return stateOf(rows.map((m) => isColumnOn(m, value[m], column)));
}

export function setColumnForAll(value: ModuleCapabilities, modules: readonly ModuleKey[], column: PermissionColumn, on: boolean): ModuleCapabilities {
  const next = { ...value };
  for (const m of modulesWithColumn(modules, column)) next[m] = setColumn(m, value[m], column, on);
  return next;
}

/** The "Full access" header: every right of every shown module. */
export function allState(value: ModuleCapabilities, modules: readonly ModuleKey[]): CheckState {
  return stateOf(modules.flatMap((m) => rowFlags(m, value[m])));
}

export function setAll(value: ModuleCapabilities, modules: readonly ModuleKey[], on: boolean): ModuleCapabilities {
  const next = { ...value };
  for (const m of modules) next[m] = setRow(m, on);
  return next;
}

/** Whether two sets of rights tick the same boxes. */
export function sameRights(a: ModuleCapabilities, b: ModuleCapabilities, modules: readonly ModuleKey[]): boolean {
  return modules.every((mod) => normalizeRow(mod, a[mod]).join() === normalizeRow(mod, b[mod]).join());
}

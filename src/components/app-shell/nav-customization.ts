import { primaryNav, type NavItem } from "./nav-items";
import { sameOrder } from "@/components/reorder-list-model";
import type { AccountFeatures } from "@/core/permissions/account-features";

export const NAV_CUSTOMIZATION_FORM_TYPE = "nav-customization" as const;
/** Left out of the menu, and of its setup, while approvals are off. */
export const APPROVAL_QUEUE_PATH = "/approvals";
/** The same while e-invoicing is off. */
export const EINVOICING_PATH = "/einvoicing";
export const FX_REVALUATION_PATH = "/accounting/fx-revaluation";

/** One sidebar group as saved: a default group (its key) or one the user made (`custom-…`, with its own name). */
export interface NavLayoutGroup {
  key: string;
  /** Only on the user's own groups; default groups take their name from `primaryNav`. */
  label?: string;
  /** Item paths, in order. */
  items: string[];
}

export interface NavCustomization {
  hiddenPaths: string[];
  /** The order of groups and items; null (nothing stored) is the default setup. */
  groups: NavLayoutGroup[] | null;
}

/** A sidebar group ready to draw. `label` is missing on the default first group, which has no heading. */
export interface NavGroup {
  key: string;
  label?: string;
  items: NavItem[];
}

export const NAV_GROUP_LABEL_MAX = 40;
const MAX_CUSTOM_GROUPS = 30;
const CUSTOM_GROUP_KEY = /^custom-\d{1,4}$/;

const ORDERED_CONFIGURABLE_PATHS: string[] = primaryNav.flatMap((group) =>
  group.items.map((item) => item.path),
);

const CONFIGURABLE_PATH_SET = new Set<string>(ORDERED_CONFIGURABLE_PATHS);

/** Return the set of every module/sub-module path in `primaryNav` that can be hidden or shown. */
export function getAllConfigurableNavPaths(): Set<string> {
  return new Set(CONFIGURABLE_PATH_SET);
}

function navGroupKey(label: string | undefined) {
  return (label ?? "General").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

const DEFAULT_GROUPS = primaryNav.map((group) => ({
  key: group.key ?? navGroupKey(group.label),
  label: group.label,
  items: group.items.map((item) => item.path),
}));
const DEFAULT_GROUP_BY_KEY = new Map(DEFAULT_GROUPS.map((group) => [group.key, group]));
const NAV_ITEM_BY_PATH = new Map(primaryNav.flatMap((group) => group.items.map((item) => [item.path, item] as const)));

export function getNavItemLabel(path: string): string {
  return NAV_ITEM_BY_PATH.get(path)?.label ?? path;
}

export function isCustomNavGroup(key: string): boolean {
  return CUSTOM_GROUP_KEY.test(key);
}

/** The name shown for a group while customizing (the first default group, which has no heading, is "General"). */
export function getNavGroupLabel(group: Pick<NavLayoutGroup, "key" | "label">): string {
  return group.label ?? DEFAULT_GROUP_BY_KEY.get(group.key)?.label ?? "General";
}

/** A key for a new group of the user's, not used by the others. */
export function nextCustomGroupKey(groups: readonly NavLayoutGroup[]): string {
  const used = groups.filter((group) => isCustomNavGroup(group.key)).map((group) => Number(group.key.slice("custom-".length)));
  return `custom-${Math.max(0, ...used) + 1}`;
}

/** Puts `entry` right after the last of its default predecessors already in `list`, or first when there is none. */
function insertAfterPredecessor<T>(list: T[], entry: T, isPredecessor: (candidate: T) => boolean) {
  list.splice(list.findLastIndex(isPredecessor) + 1, 0, entry);
}

/**
 * A complete sidebar layout from whatever is stored: unknown or repeated
 * groups and items are dropped, and every default group and item that is not
 * placed (added by a newer release, or left over from a deleted group) goes
 * to its default place. With nothing usable stored this is the default setup.
 */
export function completeNavGroups(raw: unknown): NavLayoutGroup[] {
  const groups: NavLayoutGroup[] = [];
  const placed = new Set<string>();
  let customCount = 0;

  for (const entry of Array.isArray(raw) ? raw : []) {
    if (typeof entry !== "object" || entry === null) continue;
    const { key, label, items } = entry as Record<string, unknown>;
    if (typeof key !== "string" || groups.some((group) => group.key === key)) continue;
    const group: NavLayoutGroup = { key, items: [] };
    if (!DEFAULT_GROUP_BY_KEY.has(key)) {
      const name = typeof label === "string" ? label.trim().slice(0, NAV_GROUP_LABEL_MAX).trim() : "";
      if (!isCustomNavGroup(key) || !name || customCount >= MAX_CUSTOM_GROUPS) continue;
      customCount += 1;
      group.label = name;
    }
    for (const path of Array.isArray(items) ? items : []) {
      if (typeof path !== "string" || placed.has(path) || !CONFIGURABLE_PATH_SET.has(path)) continue;
      placed.add(path);
      group.items.push(path);
    }
    groups.push(group);
  }

  DEFAULT_GROUPS.forEach((defaults, index) => {
    let group = groups.find((candidate) => candidate.key === defaults.key);
    if (!group) {
      group = { key: defaults.key, items: [] };
      const before = new Set(DEFAULT_GROUPS.slice(0, index).map((candidate) => candidate.key));
      insertAfterPredecessor(groups, group, (candidate) => before.has(candidate.key));
    }
    defaults.items.forEach((path, position) => {
      if (placed.has(path)) return;
      const before = new Set(defaults.items.slice(0, position));
      insertAfterPredecessor(group.items, path, (candidate) => before.has(candidate));
    });
  });
  return groups;
}

/** Whether two layouts show the same groups, names and items in the same places. */
export function sameNavGroups(a: readonly NavLayoutGroup[], b: readonly NavLayoutGroup[]): boolean {
  return a.length === b.length && a.every((group, index) =>
    group.key === b[index].key && group.label === b[index].label && sameOrder(group.items, b[index].items));
}

/** The layout to store: null for the default setup, so it keeps following new releases. */
export function normalizeNavGroups(raw: unknown): NavLayoutGroup[] | null {
  const groups = completeNavGroups(raw);
  return sameNavGroups(groups, completeNavGroups(null)) ? null : groups;
}

/** The sidebar's groups with their items, in the saved order (`null`: the default setup). */
export function resolveNavGroups(saved: readonly NavLayoutGroup[] | null): NavGroup[] {
  return completeNavGroups(saved).map((group, index) => ({
    key: group.key,
    // The "General" group has no heading at the top, but needs one once it sits under another group.
    label: group.label ?? DEFAULT_GROUP_BY_KEY.get(group.key)?.label ?? (index > 0 ? getNavGroupLabel(group) : undefined),
    items: group.items.flatMap((path) => NAV_ITEM_BY_PATH.get(path) ?? []),
  }));
}

/** Filter and deduplicate raw hidden paths against current `primaryNav` paths in canonical order. */
export function normalizeHiddenNavPaths(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const requested = new Set(
    raw.filter((value): value is string => typeof value === "string" && CONFIGURABLE_PATH_SET.has(value)),
  );
  return ORDERED_CONFIGURABLE_PATHS.filter((path) => requested.has(path));
}

/** Determine whether a `primaryNav` path is currently visible. */
export function isNavPathVisible(path: string, hiddenPaths: readonly string[]): boolean {
  if (!hiddenPaths.length) return true;
  return !hiddenPaths.includes(path);
}

/**
 * Pick the default business landing path when entering `/b/[businessId]`.
 * Falls back to `/settings` if every `primaryNav` tab has been hidden so users can always restore tabs.
 */
export function resolveDefaultLandingPath(
  hiddenPaths: readonly string[],
  permittedModules?: ReadonlySet<string>,
  features?: Partial<AccountFeatures>,
): string {
  const hiddenSet = new Set(hiddenPaths);
  for (const group of primaryNav) {
    for (const item of group.items) {
      if (hiddenSet.has(item.path)) continue;
      if (item.feature && features?.[item.feature] === false) continue;
      if (permittedModules) {
        if (item.module && !permittedModules.has(item.module)) continue;
        if (item.modules && !item.modules.some((m) => permittedModules.has(m))) continue;
      }
      return item.path;
    }
  }
  return !permittedModules || permittedModules.has("settings")
    ? "/settings"
    : "/settings/profile";
}

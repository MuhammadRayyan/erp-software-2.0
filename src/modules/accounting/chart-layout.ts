// Chart of accounts layout (v82): sections, groups and the order accounts are
// listed in. Pure functions, shared by the chart page, forms and reports, so
// this file is client-safe (no database access).
import { formatMoney } from "@/core/format";
import { compareNames } from "@/lib/compare-text";
import {
  accountSections,
  defaultSubtypeByType,
  fallbackGroupIdByType,
  seededAccountGroups,
  type accountSubtypes,
  type accountTypes,
} from "@/core/db/account-types";

export { accountSections, seededAccountGroups };

export type AccountType = (typeof accountTypes)[number];
export type AccountSubtype = (typeof accountSubtypes)[number];
export type AccountSection = (typeof accountSections)[number];

export const accountSectionLabels: Record<AccountSection, string> = {
  asset: "Assets",
  liability: "Liabilities",
  equity: "Equity",
  income: "Income",
  cost_of_sales: "Cost of sales",
  expense: "Expenses",
};

/** A group heading of the chart. */
export type ChartGroup = { id: string; name: string; section: AccountSection; sortOrder: number };

/** Where an account sits: its group (null: none) and its position in it. */
export type ChartMembership = { groupId: string | null; sortOrder: number };

/**
 * Why an account can't be made inactive: an asset, a debt or the owner's money
 * doesn't go away because its account is switched off. Null when nothing is on
 * it, and for income and costs: those are what happened in a year, not
 * something still there. `balanceMinor` as the chart shows it, assets by debit.
 */
export function stillOnAccount(account: { name: string; type: string }, balanceMinor: number, currency: string) {
  if (account.type === "income" || account.type === "expense" || balanceMinor === 0) return null;
  return `${account.name} still has ${formatMoney(balanceMinor, currency)}. Move that to another account first.`;
}

/** The section an account is listed in: its type, except cost-of-sales expenses. */
export function sectionOfAccount(account: { type: string; subtype: string }): AccountSection {
  if (account.type === "expense" && account.subtype === "cost_of_sales") return "cost_of_sales";
  return (accountSections as readonly string[]).includes(account.type) ? (account.type as AccountSection) : "asset";
}

/** The account type of a section. */
export function typeOfSection(section: AccountSection): AccountType {
  return section === "cost_of_sales" ? "expense" : section;
}

/** The subtype a new account in a section takes, unless its group says otherwise. */
export function defaultSubtypeOfSection(section: AccountSection): AccountSubtype {
  return section === "cost_of_sales" ? "cost_of_sales" : defaultSubtypeByType[section];
}

const SEEDED_BY_ID = new Map<string, (typeof seededAccountGroups)[number]>(seededAccountGroups.map((group) => [group.id, group]));
const GROUP_BY_SUBTYPE = new Map<string, string>(seededAccountGroups.flatMap((group) => group.subtypes.map((subtype) => [subtype, group.id] as const)));

/** The seeded group of bank and cash ledgers; those are added in Banking › Accounts, not the chart. */
export const BANK_CASH_GROUP_ID = "grp-bank-cash";

/** Subtypes that make an account work differently (banking, customer and supplier balances, VAT). */
export const functionalSubtypes: readonly AccountSubtype[] = ["bank", "cash", "accounts_receivable", "accounts_payable", "tax_payable"];

/** Whether a group is one every business starts with. */
export function isSeededGroup(groupId: string) {
  return SEEDED_BY_ID.has(groupId);
}

/** The seeded group an account of this subtype starts in (by type for an unknown subtype). */
export function defaultGroupIdForSubtype(subtype: string, type: string): string {
  return GROUP_BY_SUBTYPE.get(subtype) ?? fallbackGroupIdByType[type as AccountType] ?? fallbackGroupIdByType.asset;
}

/**
 * The subtype a seeded group gives the accounts moved into it, when that
 * subtype is only a heading (current/fixed asset, sales/other income, cost of
 * sales, operating/other expense). Null for groups of working subtypes (bank,
 * receivables, payables, tax) and for the business's own groups.
 */
export function placementSubtypeOfGroup(groupId: string): AccountSubtype | null {
  const seeded = SEEDED_BY_ID.get(groupId);
  if (!seeded || seeded.subtypes.length !== 1) return null;
  const subtype = seeded.subtypes[0];
  return functionalSubtypes.includes(subtype) ? null : subtype;
}

/** Groups in chart order: by section, then their own order, then name. */
export function sortGroups<G extends ChartGroup>(groups: readonly G[]): G[] {
  return [...groups].sort((a, b) =>
    accountSections.indexOf(a.section) - accountSections.indexOf(b.section)
    || a.sortOrder - b.sortOrder
    || compareNames(a.name, b.name)
    || a.id.localeCompare(b.id));
}

export type ArrangedGroup<R> = {
  /** The group's id; null for "Other" (accounts with no group, or one that is gone or of another section). */
  id: string | null;
  name: string;
  section: AccountSection;
  sortOrder: number;
  rows: R[];
};

type ArrangeableRow = { id: string; name: string; type: string; subtype: string; groupId?: string | null; sortOrder?: number };

/**
 * Rows arranged under their groups in chart order: sections in order, each
 * section's groups by their order (empty groups included unless
 * `includeEmpty` is false), then a trailing "Other" group for rows with no
 * group (or a missing group, or one of another section). Within a group, rows
 * go by their position, then name. `membership` (account id → group and
 * position) overrides the rows' own groupId / sortOrder, for rows that do not
 * carry them (report lines).
 */
export function arrangeByGroups<R extends ArrangeableRow>(
  rows: readonly R[],
  groups: readonly ChartGroup[],
  membership?: ReadonlyMap<string, ChartMembership>,
  options: { includeEmpty?: boolean } = {},
): ArrangedGroup<R>[] {
  const includeEmpty = options.includeEmpty ?? true;
  const ordered = sortGroups(groups);
  const byId = new Map(ordered.map((group) => [group.id, group]));
  const buckets = new Map<string, R[]>();
  const other = new Map<AccountSection, R[]>();
  const positionOf = new Map<string, number>();
  for (const row of rows) {
    const placed = membership?.get(row.id);
    const groupId = placed ? placed.groupId : row.groupId ?? null;
    positionOf.set(row.id, placed ? placed.sortOrder : row.sortOrder ?? 0);
    const section = sectionOfAccount(row);
    const group = groupId ? byId.get(groupId) : undefined;
    if (group && group.section === section) push(buckets, group.id, row);
    else push(other, section, row);
  }
  const byPosition = (a: R, b: R) =>
    (positionOf.get(a.id) ?? 0) - (positionOf.get(b.id) ?? 0)
    || compareNames(a.name, b.name)
    || a.id.localeCompare(b.id);
  const result: ArrangedGroup<R>[] = [];
  for (const section of accountSections) {
    for (const group of ordered.filter((entry) => entry.section === section)) {
      const members = (buckets.get(group.id) ?? []).sort(byPosition);
      if (members.length || includeEmpty) result.push({ id: group.id, name: group.name, section, sortOrder: group.sortOrder, rows: members });
    }
    const rest = other.get(section);
    if (rest?.length) result.push({ id: null, name: "Other", section, sortOrder: Number.MAX_SAFE_INTEGER, rows: rest.sort(byPosition) });
  }
  return result;
}

function push<K, R>(map: Map<K, R[]>, key: K, row: R) {
  const list = map.get(key);
  if (list) list.push(row);
  else map.set(key, [row]);
}

/** Rows in chart order (as arrangeByGroups lists them). */
export function sortByChart<R extends ArrangeableRow>(
  rows: readonly R[],
  groups: readonly ChartGroup[],
  membership?: ReadonlyMap<string, ChartMembership>,
): R[] {
  return arrangeByGroups(rows, groups, membership, { includeEmpty: false }).flatMap((group) => group.rows);
}

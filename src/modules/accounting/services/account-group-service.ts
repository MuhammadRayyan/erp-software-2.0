import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { cache } from "react";
import { getBusinessDb } from "@/core/db/business";
import { logger } from "@/core/logger";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { accountGroupInputSchema, accountGroupRenameSchema, type AccountGroupInput } from "../account-input";
import {
  accountSectionLabels,
  defaultGroupIdForSubtype,
  isSeededGroup,
  sectionOfAccount,
  sortGroups,
  type AccountSection,
  type ChartGroup,
  type ChartMembership,
} from "../chart-layout";

type Sqlite = Database.Database;

type GroupRow = { id: string; name: string; section: AccountSection; sort_order: number };

const toGroup = (row: GroupRow): ChartGroup => ({ id: row.id, name: row.name, section: row.section, sortOrder: row.sort_order });

/** All groups of the chart, in chart order (sections, then each section's order). */
export function readAccountGroups(sqlite: Sqlite): ChartGroup[] {
  return sortGroups((sqlite.prepare("SELECT id, name, section, sort_order FROM account_groups").all() as GroupRow[]).map(toGroup));
}

export function readAccountGroup(sqlite: Sqlite, groupId: string): ChartGroup | null {
  const row = sqlite.prepare("SELECT id, name, section, sort_order FROM account_groups WHERE id = ?").get(groupId) as GroupRow | undefined;
  return row ? toGroup(row) : null;
}

/** The groups of the chart, in chart order. */
export const listAccountGroups = cache((businessId: string, userId: string) => readAccountGroups(getBusinessDb(businessId, userId).sqlite));

export type ChartLayoutGroup = ChartGroup & { isSeeded: boolean; accountCount: number };

/**
 * The chart's arrangement, for pages and reports: its groups in chart order
 * (with how many accounts each holds) and each account's group and position.
 * Arrange rows with arrangeByGroups(rows, layout.groups, layout.membership).
 */
export const getChartLayout = cache((businessId: string, userId: string) => {
  const { sqlite } = getBusinessDb(businessId, userId);
  const rows = sqlite.prepare("SELECT id, group_id, sort_order FROM accounts").all() as { id: string; group_id: string | null; sort_order: number }[];
  const membership = new Map<string, ChartMembership>(rows.map((row) => [row.id, { groupId: row.group_id, sortOrder: row.sort_order }]));
  const counts = new Map<string, number>();
  for (const row of rows) if (row.group_id) counts.set(row.group_id, (counts.get(row.group_id) ?? 0) + 1);
  const groups: ChartLayoutGroup[] = readAccountGroups(sqlite).map((group) => ({
    ...group,
    isSeeded: isSeededGroup(group.id),
    accountCount: counts.get(group.id) ?? 0,
  }));
  return { groups, membership };
});

/**
 * The group an account created by the system (payroll, gratuity, FX, opening
 * balances, banking, imports) goes in: its subtype's seeded group, or when
 * that one was deleted the first group of its section, or none ("Other").
 */
export function groupForNewAccount(sqlite: Sqlite, type: string, subtype: string): string | null {
  const preferred = defaultGroupIdForSubtype(subtype, type);
  if (sqlite.prepare("SELECT 1 FROM account_groups WHERE id = ?").get(preferred)) return preferred;
  const first = sqlite.prepare("SELECT id FROM account_groups WHERE section = ? ORDER BY sort_order, name COLLATE NOCASE, id LIMIT 1")
    .get(sectionOfAccount({ type, subtype })) as { id: string } | undefined;
  return first?.id ?? null;
}

/** The next position at the end of a group. */
export function nextSortOrderInGroup(sqlite: Sqlite, groupId: string | null) {
  if (!groupId) return 0;
  return (sqlite.prepare("SELECT COALESCE(MAX(sort_order), 0) + 1 AS next FROM accounts WHERE group_id = ?").get(groupId) as { next: number }).next;
}

/**
 * Inserts an account row, last in its group (`groupId`, or the group for its
 * subtype). The one place accounts are inserted, so every account is grouped.
 * With `orIgnore`, an existing id is left alone. Returns whether a row was added.
 */
export function insertAccountRow(
  sqlite: Sqlite,
  account: {
    id: string;
    name: string;
    type: string;
    subtype: string;
    isSystem: boolean;
    isActive?: boolean;
    groupId?: string | null;
    now?: string;
    orIgnore?: boolean;
  },
) {
  if (account.orIgnore && sqlite.prepare("SELECT 1 FROM accounts WHERE id = ?").get(account.id)) return false;
  const groupId = account.groupId === undefined ? groupForNewAccount(sqlite, account.type, account.subtype) : account.groupId;
  const now = account.now ?? new Date().toISOString();
  sqlite.prepare(`
    INSERT INTO accounts (id, name, type, subtype, is_system, is_active, group_id, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(account.id, account.name, account.type, account.subtype, account.isSystem ? 1 : 0, account.isActive === false ? 0 : 1,
    groupId, nextSortOrderInGroup(sqlite, groupId), now, now);
  return true;
}

function logGroupActivity(
  businessId: string,
  userId: string,
  sqlite: Sqlite,
  entry: { action: string; groupId: string | null; name: string | null; summary: string; details?: Record<string, unknown> },
) {
  try {
    recordActivity(businessId, {
      userId,
      action: entry.action,
      entityType: "account_group",
      entityId: entry.groupId,
      entityNumber: entry.name,
      summary: entry.summary,
      details: entry.details ?? null,
      sqlite,
    });
  } catch (error) {
    logger.error("Chart of accounts group activity log entry failed", { error, businessId, userId, metadata: { groupId: entry.groupId, action: entry.action } });
  }
}

function assertUniqueName(sqlite: Sqlite, section: AccountSection, name: string, exceptId: string | null) {
  const clash = sqlite.prepare("SELECT 1 FROM account_groups WHERE section = ? AND name = ? COLLATE NOCASE AND id <> ?")
    .get(section, name, exceptId ?? "");
  if (clash) throw new Error(`${accountSectionLabels[section]} already has a group called "${name}".`);
}

/** A new group, last in its section. */
export function createAccountGroup(businessId: string, userId: string, input: AccountGroupInput) {
  assertMutationPermission(businessId, userId, "accounting", "create");
  const data = accountGroupInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const id = randomUUID();
  sqlite.transaction(() => {
    assertUniqueName(sqlite, data.section, data.name, null);
    const next = (sqlite.prepare("SELECT COALESCE(MAX(sort_order), 0) + 1 AS next FROM account_groups WHERE section = ?").get(data.section) as { next: number }).next;
    const now = new Date().toISOString();
    sqlite.prepare("INSERT INTO account_groups (id, name, section, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, data.name, data.section, next, now, now);
  }).immediate();
  logGroupActivity(businessId, userId, sqlite, {
    action: "created", groupId: id, name: data.name,
    summary: `Created group "${data.name}" (${accountSectionLabels[data.section]})`,
    details: { name: data.name, section: data.section },
  });
  return id;
}

export function renameAccountGroup(businessId: string, userId: string, groupId: string, input: { name: string }) {
  assertMutationPermission(businessId, userId, "accounting", "edit");
  const { name } = accountGroupRenameSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const previous = sqlite.transaction(() => {
    const group = readAccountGroup(sqlite, groupId);
    if (!group) throw new Error("Group not found.");
    if (group.name === name) return group.name;
    assertUniqueName(sqlite, group.section, name, groupId);
    sqlite.prepare("UPDATE account_groups SET name = ?, updated_at = ? WHERE id = ?").run(name, new Date().toISOString(), groupId);
    return group.name;
  }).immediate();
  if (previous === name) return;
  logGroupActivity(businessId, userId, sqlite, {
    action: "updated", groupId, name,
    summary: `Renamed group "${previous}" to "${name}"`,
    details: { from: previous, to: name },
  });
}

/** Deletes a group with no accounts in it. */
export function deleteAccountGroup(businessId: string, userId: string, groupId: string) {
  assertMutationPermission(businessId, userId, "accounting", "delete");
  const { sqlite } = getBusinessDb(businessId, userId);
  const group = sqlite.transaction(() => {
    const group = readAccountGroup(sqlite, groupId);
    if (!group) throw new Error("Group not found.");
    if (sqlite.prepare("SELECT 1 FROM accounts WHERE group_id = ? LIMIT 1").get(groupId)) {
      throw new Error("Move or delete the accounts in this group first.");
    }
    sqlite.prepare("DELETE FROM account_groups WHERE id = ?").run(groupId);
    return group;
  }).immediate();
  logGroupActivity(businessId, userId, sqlite, {
    action: "deleted", groupId, name: group.name,
    summary: `Deleted group "${group.name}" (${accountSectionLabels[group.section]})`,
    details: { name: group.name, section: group.section },
  });
}

export type ReorderChartInput = {
  /** Every group of one section, in their new order. */
  groups?: string[];
  /** Every account of one group, in their new order. */
  accounts?: { groupId: string; ids: string[] };
};

function assertSameSet(ids: readonly string[], current: readonly string[], what: string) {
  if (new Set(ids).size !== ids.length) throw new Error(`The new order lists a ${what} twice.`);
  const known = new Set(current);
  if (ids.length !== current.length || ids.some((id) => !known.has(id))) {
    throw new Error(`The ${what}s changed since the page was opened. Reload and try again.`);
  }
}

/**
 * Rearranges the chart: the groups of one section, and/or the accounts of one
 * group, each list complete and in its new order (positions become 1..n).
 * Moving an account to another group is an account edit (updateAccount).
 */
export function reorderChart(businessId: string, userId: string, input: ReorderChartInput) {
  assertMutationPermission(businessId, userId, "accounting", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const details: Record<string, unknown> = {};
  sqlite.transaction(() => {
    const now = new Date().toISOString();
    if (input.groups?.length) {
      const first = readAccountGroup(sqlite, input.groups[0]);
      if (!first) throw new Error("The groups changed since the page was opened. Reload and try again.");
      const current = (sqlite.prepare("SELECT id FROM account_groups WHERE section = ?").all(first.section) as { id: string }[]).map((row) => row.id);
      assertSameSet(input.groups, current, "group");
      const update = sqlite.prepare("UPDATE account_groups SET sort_order = ?, updated_at = ? WHERE id = ?");
      input.groups.forEach((id, index) => update.run(index + 1, now, id));
      details.section = first.section;
      details.groups = input.groups;
    }
    if (input.accounts) {
      const group = readAccountGroup(sqlite, input.accounts.groupId);
      if (!group) throw new Error("The groups changed since the page was opened. Reload and try again.");
      const current = (sqlite.prepare("SELECT id FROM accounts WHERE group_id = ?").all(group.id) as { id: string }[]).map((row) => row.id);
      assertSameSet(input.accounts.ids, current, "account");
      const update = sqlite.prepare("UPDATE accounts SET sort_order = ? WHERE id = ?");
      input.accounts.ids.forEach((id, index) => update.run(index + 1, id));
      details.groupId = group.id;
      details.accounts = input.accounts.ids;
    }
  }).immediate();
  if (!Object.keys(details).length) return;
  logGroupActivity(businessId, userId, sqlite, {
    action: "updated", groupId: (details.groupId as string | undefined) ?? null, name: null,
    summary: "Rearranged chart of accounts",
    details,
  });
}

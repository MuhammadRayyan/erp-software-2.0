import type Database from "better-sqlite3";
import { addMinor } from "../calculations/money";

export type ProjectAmount = { accountId: string; projectId: string | null; amountMinor: number };

export function addProjectAmount(
  group: Map<string, ProjectAmount>,
  accountId: string,
  projectId: string | null,
  amount: number,
) {
  const key = `${accountId}\u0000${projectId ?? ""}`;
  const current = group.get(key);
  group.set(key, {
    accountId,
    projectId,
    amountMinor: addMinor([current?.amountMinor ?? 0, amount]),
  });
}

/** The accounts of a document's `kept` lines (document-line-calculator.ts) and of their tax codes: they may be inactive since. */
export function keptAccountIds(sqlite: Database.Database, lines: readonly { accountId: string; taxCodeId: string; kept?: boolean }[]): string[] {
  const kept = lines.filter((line) => line.kept);
  if (!kept.length) return [];
  const vatAccounts = sqlite.prepare("SELECT sales_tax_account_id FROM tax_codes WHERE id IN (SELECT value FROM json_each(@ids)) UNION SELECT purchase_tax_account_id FROM tax_codes WHERE id IN (SELECT value FROM json_each(@ids))")
    .pluck().all({ ids: JSON.stringify(kept.map((line) => line.taxCodeId)) }) as (string | null)[];
  return [...kept.map((line) => line.accountId), ...vatAccounts.filter((id): id is string => id !== null)];
}

/** Whether an account is a cost: a line on it carries its project, one on the inventory account doesn't. */
export function costAccountCheck(sqlite: Database.Database): (accountId: string) => boolean {
  const costs = new Set(sqlite.prepare("SELECT id FROM accounts WHERE type = 'expense'").pluck().all() as string[]);
  return (accountId) => costs.has(accountId);
}

export function addAmount(group: Map<string, number>, accountId: string, amount: number) {
  group.set(accountId, addMinor([group.get(accountId) ?? 0, amount]));
}

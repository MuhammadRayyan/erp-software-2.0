import type Database from "better-sqlite3";
import type { MonthEntries } from "./pay-lines";

export function groupByEmployee<T extends { employeeId: string }>(rows: readonly T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const own = groups.get(row.employeeId);
    if (own) own.push(row);
    else groups.set(row.employeeId, [row]);
  }
  return groups;
}

/** What was typed for the month, per employee. */
export function readEntries(sqlite: Database.Database, period: string, employeeId?: string): Map<string, MonthEntries> {
  const rows = sqlite.prepare(`
    SELECT x.employee_id AS employeeId, x.item_id AS itemId, i.kind, x.advance_id AS advanceId, x.amount_minor AS amountMinor, x.quantity_micros AS quantityMicros, x.note
    FROM payroll_entries x LEFT JOIN payslip_items i ON i.id = x.item_id WHERE x.period = @period ${employeeId ? "AND x.employee_id = @employee" : ""} ORDER BY i.position, x.rowid
  `).all({ period, ...(employeeId ? { employee: employeeId } : {}) }) as { employeeId: string; itemId: string | null; kind: string | null; advanceId: string | null; amountMinor: number; quantityMicros: number | null; note: string | null }[];
  return new Map([...groupByEmployee(rows)].map(([id, own]) => [id, {
    items: new Map(own.filter((row) => row.itemId && row.kind !== "unpaid_leave").map((row) => [row.itemId!, { amountMinor: row.amountMinor, note: row.note }])),
    unpaidDaysMicros: own.find((row) => row.kind === "unpaid_leave")?.quantityMicros ?? null,
    advances: new Map(own.filter((row) => row.advanceId).map((row) => [row.advanceId!, row.amountMinor])),
  }]));
}

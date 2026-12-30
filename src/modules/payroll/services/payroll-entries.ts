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

type Row = { employeeId: string; itemId: string | null; kind: string | null; advanceId: string | null; amountMinor: number; quantityMicros: number | null; note: string | null };
const COLUMNS = "x.employee_id AS employeeId, x.item_id AS itemId, i.kind, x.advance_id AS advanceId, x.amount_minor AS amountMinor, x.quantity_micros AS quantityMicros, x.note";
const perEmployee = (rows: readonly Row[]) => new Map([...groupByEmployee(rows)].map(([id, own]): [string, MonthEntries] => [id, {
  items: new Map(own.filter((row) => row.itemId && row.kind !== "unpaid_leave").map((row) => [row.itemId!, { amountMinor: row.amountMinor, hoursMicros: row.quantityMicros, note: row.note }])),
  unpaidDaysMicros: own.find((row) => row.kind === "unpaid_leave")?.quantityMicros ?? null,
  advances: new Map(own.filter((row) => row.advanceId).map((row) => [row.advanceId!, row.amountMinor])),
}]));

/** What was typed for the month, per employee. */
export function readEntries(sqlite: Database.Database, period: string, employeeId?: string): Map<string, MonthEntries> {
  return perEmployee(sqlite.prepare(`
    SELECT ${COLUMNS}
    FROM payroll_entries x LEFT JOIN payslip_items i ON i.id = x.item_id WHERE x.period = @period ${employeeId ? "AND x.employee_id = @employee" : ""} ORDER BY i.position, x.rowid
  `).all({ period, ...(employeeId ? { employee: employeeId } : {}) }) as Row[]);
}

/** The same for the month each employee left in. */
export const readLastEntries = (sqlite: Database.Database) => perEmployee(sqlite.prepare(`
  SELECT ${COLUMNS} FROM employees e INNER JOIN payroll_entries x ON x.employee_id = e.id AND x.period = substr(e.leaving_date, 1, 7) LEFT JOIN payslip_items i ON i.id = x.item_id ORDER BY i.position, x.rowid
`).all() as Row[]);

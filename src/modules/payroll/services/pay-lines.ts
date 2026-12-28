import { formatDate } from "@/core/format";
import { addMinor, roundMinorRatio } from "@/modules/accounting/calculations/money";
import type { PayslipItemKind } from "../payroll-input";
import { MAX_DEDUCTION_SHARE, unpaidLeaveMinor, wageOf, type LeavePay } from "../payroll-rules";
import { daysEmployed, daysInPeriod } from "../payroll-periods";
import type { OpenAdvance } from "./advance-service";
import type { PayslipItemRecord } from "./payslip-item-service";

/**
 * What a month's payslip is made of, worked out without touching the database:
 * the salary valid for the month, what was typed for it, days of unpaid leave,
 * and the advances due. The month's list, a new payslip and the posting all
 * use the same lines, so what the screen shows is what is posted.
 */

export type PayslipDraftLine = {
  itemId: string | null;
  itemKind: string | null;
  type: "earnings" | "deduction";
  description: string;
  accountId: string;
  amountMinor: number;
  /** Days, on an unpaid leave line. */
  quantityMicros: number | null;
  advanceId: string | null;
};

/** One thing an employee is paid, or has deducted, every month. */
export type SalaryItem = { itemId: string; name: string; type: "earnings" | "deduction"; kind: string | null; accountId: string; amountMinor: number };

/** What the salary of a month is worked out from. */
export type PaidEmployee = { joiningDate: string | null; leavingDate: string | null; payItems: readonly SalaryItem[]; monthlySalaryMinor: number };

export const basicOf = (items: readonly SalaryItem[]) => addMinor(items.filter((item) => item.kind === "basic").map((item) => item.amountMinor));

/** What was typed for one employee and month. */
export type MonthEntries = {
  /** Payslip item → amount in place of what the salary says. */
  items: ReadonlyMap<string, { amountMinor: number; note: string | null }>;
  unpaidDaysMicros: number | null;
  /** Advance → deduction in place of the agreed one. */
  advances: ReadonlyMap<string, number>;
};

/** The salary for a month as payslip lines; a month worked in part is paid by its days. */
export function salaryLines(employee: PaidEmployee, period: string): PayslipDraftLine[] {
  const worked = daysEmployed(period, employee.joiningDate, employee.leavingDate);
  const days = daysInPeriod(period);
  return employee.payItems.map((item) => {
    const partial = item.type === "earnings" && worked !== null;
    return {
      itemId: item.itemId, itemKind: item.kind, type: item.type, accountId: item.accountId, quantityMicros: null, advanceId: null,
      description: partial ? `${item.name} (${worked} of ${days} days)` : item.name,
      amountMinor: partial ? roundMinorRatio(BigInt(item.amountMinor) * BigInt(worked), BigInt(days)) : item.amountMinor,
    };
  }).filter((line) => line.amountMinor > 0);
}

/** What unpaid leave in a month is worked out from (unpaidLeaveMinor). */
export const leavePayOf = (employee: PaidEmployee, period: string): LeavePay => ({
  monthlyMinor: employee.monthlySalaryMinor,
  payMinor: addMinor(salaryLines(employee, period).filter((line) => line.type === "earnings").map((line) => line.amountMinor)),
  days: daysEmployed(period, employee.joiningDate, employee.leavingDate) ?? daysInPeriod(period),
});

export const daysText = (micros: number) => `${micros / 1_000_000} ${micros === 1_000_000 ? "day" : "days"}`;

/**
 * Whether a payslip holds the employee's salary for the month, and is not only
 * a bonus or an allowance paid apart: it pays the basic salary or another item
 * of their normal pay. One without items (imported, or all written by hand)
 * counts as the salary, so that it is never paid twice; so does any pay of
 * someone with no fixed salary, who lives on commission or overtime.
 */
export function holdsSalary(employee: Pick<PaidEmployee, "payItems">, lines: readonly { type: string; itemId: string | null; itemKind: string | null }[], variableItems: ReadonlySet<string>) {
  const earned = lines.filter((line) => line.type === "earnings");
  const normal = new Set(employee.payItems.filter((item) => item.type === "earnings" && !variableItems.has(item.itemId)).map((item) => item.itemId));
  if (!normal.size && earned.some((line) => line.itemKind !== "gratuity" && line.itemKind !== "leave_salary")) return true;
  return earned.every((line) => !line.itemId) || earned.some((line) => line.itemKind === "basic" || (line.itemId !== null && normal.has(line.itemId)));
}

export const netOf = (lines: readonly { type: string; amountMinor: number }[]) =>
  addMinor(lines.map((line) => (line.type === "earnings" ? line.amountMinor : -line.amountMinor)));

const earningsFirst = (lines: PayslipDraftLine[]) => lines.sort((a, b) => Number(a.type === "deduction") - Number(b.type === "deduction"));

const advanceLine = (advance: OpenAdvance, itemId: string | null, amountMinor: number): PayslipDraftLine =>
  ({ itemId, itemKind: "advance", type: "deduction", description: `Advance ${advance.advanceNumber}`, accountId: advance.accountId, amountMinor, quantityMicros: null, advanceId: advance.id });

/**
 * Deductions for the advances due this month. By itself the app keeps all
 * deductions within half of the pay, the most the Labour Law allows; a final
 * payslip (`all`) takes back what the pay can cover. An amount typed for the
 * month is taken as it is, up to what is left of the advance.
 */
export function advanceLines(advances: readonly OpenAdvance[], pay: readonly { type: string; itemKind: string | null; amountMinor: number }[], itemId: string | null, options: { all?: boolean; typed?: ReadonlyMap<string, number> } = {}): PayslipDraftLine[] {
  const typedOf = (advance: OpenAdvance) => {
    const typed = options.typed?.get(advance.id);
    return typed === undefined ? null : Math.min(typed, advance.balanceMinor);
  };
  const typedMinor = addMinor(advances.map((advance) => typedOf(advance) ?? 0));
  const { wageMinor, deductionsMinor } = wageOf(pay);
  let left = Math.max(0, (options.all ? netOf(pay) : Math.floor((wageMinor * MAX_DEDUCTION_SHARE) / 100) - deductionsMinor) - typedMinor);
  return advances.flatMap((advance) => {
    const typed = typedOf(advance);
    const amountMinor = typed ?? Math.min(advance.proposedMinor, left);
    if (typed === null) left -= amountMinor;
    return amountMinor > 0 ? [advanceLine(advance, itemId, amountMinor)] : [];
  });
}

export type MonthPay = {
  employee: PaidEmployee;
  period: string;
  items: readonly PayslipItemRecord[];
  entries?: MonthEntries;
  /** Unpaid leave recorded for the month, and the days of posted months recorded too late for their payslip. */
  leave?: { micros: number; lateMicros: number };
  /** Items another payslip of the month pays already (a bonus paid apart). */
  paidApart?: ReadonlySet<string>;
  /** What months already posted fell short by after a raise (salary-service.ts). */
  difference?: { amountMinor: number; label: string };
};

export const itemOfKind = (items: readonly PayslipItemRecord[], kind: PayslipItemKind) => items.find((item) => item.kind === kind && item.isActive) ?? items.find((item) => item.kind === kind);

/** What months already posted fell short by, as a line of its own. */
export function differenceLine(items: readonly PayslipItemRecord[], difference: MonthPay["difference"]): PayslipDraftLine[] {
  const item = itemOfKind(items, "salary_difference");
  return item && difference?.amountMinor ? [{ itemId: item.id, itemKind: item.kind, type: "earnings", description: `${item.name}: ${difference.label}`, accountId: item.accountId, amountMinor: difference.amountMinor, quantityMicros: null, advanceId: null }] : [];
}

/** Unpaid days a payslip takes off by itself: at most the days of the month worked, the rest waits for the next one. */
export const recordedDays = (leave: MonthPay["leave"], employee: Pick<PaidEmployee, "joiningDate" | "leavingDate">, period: string) =>
  Math.min((leave?.micros ?? 0) + (leave?.lateMicros ?? 0), (daysEmployed(period, employee.joiningDate, employee.leavingDate) ?? daysInPeriod(period)) * 1_000_000);

/** The month's pay without advances: salary, what was typed, a difference still owed, and days of unpaid leave. */
export function payLines({ employee, period, items, entries, leave, paidApart, difference }: MonthPay): PayslipDraftLine[] {
  const itemOf = new Map(items.map((item) => [item.id, item]));
  const leaveItem = itemOfKind(items, "unpaid_leave");
  const typed = [...entries?.items ?? []].filter(([itemId]) => itemId !== leaveItem?.id && itemOf.has(itemId) && !paidApart?.has(itemId));
  const replaced = new Set(typed.map(([itemId]) => itemId));
  const lines = [
    ...salaryLines(employee, period).filter((line) => !replaced.has(line.itemId!) && !paidApart?.has(line.itemId!)),
    ...typed.filter(([, entry]) => entry.amountMinor > 0).map(([itemId, { amountMinor, note }]): PayslipDraftLine => {
      const item = itemOf.get(itemId)!;
      return { itemId, itemKind: item.kind, type: item.type, description: note ? `${item.name}: ${note}` : item.name, accountId: item.accountId, amountMinor, quantityMicros: null, advanceId: null };
    }),
  ];
  lines.push(...differenceLine(items, difference).filter((line) => !replaced.has(line.itemId!) && !paidApart?.has(line.itemId!)));
  const daysMicros = entries?.unpaidDaysMicros ?? recordedDays(leave, employee, period);
  if (leaveItem && daysMicros > 0 && !paidApart?.has(leaveItem.id)) {
    // Never more than the month pays in salary, also when a part of it was left out.
    const salaryMinor = addMinor(lines.filter((line) => line.type === "earnings" && employee.payItems.some((item) => item.itemId === line.itemId)).map((line) => line.amountMinor));
    const amountMinor = Math.min(salaryMinor, unpaidLeaveMinor(leavePayOf(employee, period), daysMicros / 1_000_000));
    const late = entries?.unpaidDaysMicros == null && leave?.lateMicros ? Math.min(leave.lateMicros, daysMicros) : 0;
    if (amountMinor > 0) lines.push({ itemId: leaveItem.id, itemKind: leaveItem.kind, type: leaveItem.type, description: `${leaveItem.name} (${daysText(daysMicros)}${late ? `, ${late / 1_000_000} of them from before` : ""})`, accountId: leaveItem.accountId, amountMinor, quantityMicros: daysMicros, advanceId: null });
  }
  return earningsFirst(lines);
}

/** The whole payslip of a month, advances included. */
export function monthLines(pay: MonthPay, advances: readonly OpenAdvance[]): PayslipDraftLine[] {
  const lines = payLines(pay);
  return [...lines, ...advanceLines(advances, lines, itemOfKind(pay.items, "advance")?.id ?? null, { typed: pay.entries?.advances })];
}

/**
 * The salary of the month was posted before it was known that the employee
 * leaves in it: what it paid beyond the last day comes back, as a line of
 * unpaid leave, so that a second final payslip sees it and does not take it
 * again.
 */
export function paidBeyondLine(employee: PaidEmployee, lastDay: string, amountMinor: number, items: readonly PayslipItemRecord[]): PayslipDraftLine[] {
  const leaveItem = items.find((item) => item.kind === "unpaid_leave" && item.isActive);
  const accountId = leaveItem?.accountId ?? employee.payItems.find((item) => item.kind === "basic")?.accountId;
  if (amountMinor <= 0 || !accountId) return [];
  return [{ itemId: leaveItem?.id ?? null, itemKind: leaveItem?.kind ?? null, type: "deduction", description: `Salary already paid for the days after ${formatDate(lastDay)}`, accountId, amountMinor, quantityMicros: null, advanceId: null }];
}

/** What payslips of a month paid in salary, less the days of unpaid leave taken off. A line without an item counts: it was written by hand or imported. */
export function salaryPaid(employee: Pick<PaidEmployee, "payItems">, lines: readonly PayslipDraftLine[]) {
  const normal = new Set(employee.payItems.map((item) => item.itemId));
  return addMinor(lines.map((line) => (line.type === "earnings"
    ? line.itemKind === "basic" || !line.itemId || normal.has(line.itemId) ? line.amountMinor : 0
    : line.itemKind === "unpaid_leave" ? -line.amountMinor : 0)));
}

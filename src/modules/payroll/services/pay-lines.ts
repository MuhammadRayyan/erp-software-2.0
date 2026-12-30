import { countLabel, formatDate } from "@/core/format";
import { addMinor, roundMinorRatio } from "@/modules/accounting/calculations/money";
import { hoursText, overtimeMinor } from "../overtime";
import type { PayslipItemKind } from "../payroll-input";
import { MAX_DEDUCTION_SHARE, takeBackLimit, unpaidLeaveMinor, wageOf, type LeavePay } from "../payroll-rules";
import { daysEmployed, daysInPeriod, periodLabel } from "../payroll-periods";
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
  /** Days of unpaid leave or of unused leave paid out; hours of overtime. */
  quantityMicros: number | null;
  advanceId: string | null;
  /** The posted month this line corrects (corrections.ts); null for the payslip's own month. */
  correctsPeriod?: string | null;
};

/** One thing an employee is paid, or has deducted, every month. */
export type SalaryItem = { itemId: string; name: string; type: "earnings" | "deduction"; kind: string | null; accountId: string; amountMinor: number };

/** What the salary of a month is worked out from. */
export type PaidEmployee = { joiningDate: string | null; leavingDate: string | null; payItems: readonly SalaryItem[]; monthlySalaryMinor: number };

export const basicOf = (items: readonly SalaryItem[]) => addMinor(items.filter((item) => item.kind === "basic").map((item) => item.amountMinor));

/** What was typed for one employee and month. */
export type MonthEntries = {
  /** Payslip item → amount in place of what the salary says. Hours of overtime without an amount are worked out. */
  items: ReadonlyMap<string, { amountMinor: number; hoursMicros?: number | null; note: string | null }>;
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

/** Days in words, to the hundredth: a correction taken off in parts has odd ones. */
export const daysText = (micros: number) => countLabel(Math.round(micros / 10_000) / 100, "day");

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

/** Items a further payslip of the month pays, so that they are not paid twice; a line that corrects another month says nothing about this one. */
export const paidApartBy = (lines: readonly PayslipDraftLine[]) => lines.flatMap((line) => (line.itemId && !line.advanceId && !line.correctsPeriod ? [line.itemId] : []));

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
export function advanceLines(advances: readonly OpenAdvance[], pay: readonly { type: string; itemKind: string | null; amountMinor: number; correctsPeriod?: string | null }[], itemId: string | null, options: { all?: boolean; typed?: ReadonlyMap<string, number>; period?: string } = {}): PayslipDraftLine[] {
  const typedOf = (advance: OpenAdvance) => {
    const typed = options.typed?.get(advance.id);
    return typed === undefined ? null : Math.min(typed, advance.balanceMinor);
  };
  const typedMinor = addMinor(advances.map((advance) => typedOf(advance) ?? 0));
  const { wageMinor, deductionsMinor } = wageOf(pay, options.period);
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
  /** Unpaid leave recorded for the month. */
  leaveMicros?: number;
  /** Items another payslip of the month pays already (a bonus paid apart). */
  paidApart?: ReadonlySet<string>;
  /** What months already posted fell short by after a raise, and what else changed about them (corrections.ts). */
  difference?: { amountMinor: number; label: string };
  earlier?: readonly MonthCorrection[];
  /** A final payslip: there is no later one that could take back the rest. */
  final?: boolean;
  /** What a draft of the month took back already: only the rest up to the limits is still to come. */
  tookBackMinor?: number;
};

/** What a posted month is still owed (or, below zero, was paid too much) after its leave or its first or last day changed. */
export type MonthCorrection = {
  period: string;
  amountMinor: number;
  reason: "leave" | "days" | "after_last_day" | "salary" | "other";
  /** Days of leave, or of employment, it stands for. */
  micros: number | null;
  lastDay: string | null;
  /** The month being made again: a later payslip settled it while this one was void. */
  isOwn?: boolean;
};

export const itemOfKind = (items: readonly PayslipItemRecord[], kind: PayslipItemKind) => items.find((item) => item.kind === kind && item.isActive) ?? items.find((item) => item.kind === kind);

/** What months already posted fell short by, as a line of its own. */
export function differenceLine(items: readonly PayslipItemRecord[], difference: MonthPay["difference"]): PayslipDraftLine[] {
  const item = itemOfKind(items, "salary_difference");
  return item && difference?.amountMinor ? [{ itemId: item.id, itemKind: item.kind, type: "earnings", description: `${item.name}: ${difference.label}`, accountId: item.accountId, amountMinor: difference.amountMinor, quantityMicros: null, advanceId: null }] : [];
}

/** Unpaid days a payslip takes off by itself: those recorded, at most the days of the month worked. */
export const recordedDays = (leaveMicros: number | undefined, employee: Pick<PaidEmployee, "joiningDate" | "leavingDate">, period: string) =>
  Math.min(leaveMicros ?? 0, (daysEmployed(period, employee.joiningDate, employee.leavingDate) ?? daysInPeriod(period)) * 1_000_000);

/** A correction in the words of the payslip. */
export function correctionText({ period, amountMinor, reason, micros, lastDay, isOwn }: MonthCorrection) {
  const month = periodLabel(period);
  const back = amountMinor > 0;
  // Beside the line it balances out.
  if (isOwn) return reason === "leave" ? `Unpaid leave already ${back ? "taken off" : "given back"} on a later payslip (${daysText(micros!)})` : back ? "Already taken back on a later payslip" : "Already paid on a later payslip";
  if (reason === "leave") return back ? `Unpaid leave given back, ${month} (${daysText(micros!)})` : `Unpaid leave, ${month} (${daysText(micros!)})`;
  if (reason === "days") return back ? `Salary for ${daysText(micros!)} more, ${month}` : `Salary paid for ${daysText(micros!)} too many, ${month}`;
  if (reason === "salary") return `Salary paid too much, ${month}`;
  if (reason === "after_last_day") return `Salary already paid for the days after ${formatDate(lastDay!)}`;
  return `Correction for ${month}`;
}

const NO_LIMIT = { payMinor: Number.MAX_SAFE_INTEGER, takeBackMinor: Number.MAX_SAFE_INTEGER };

/**
 * Corrections as lines, each with its month. What was paid too much comes off
 * as unpaid leave: only as far as this pay reaches (`payMinor`), and for
 * another month at most a fifth of it (`takeBackMinor`). The rest waits for the
 * next payslip. What a later payslip paid for this very month is not owed
 * twice, so only the pay limits that.
 */
export function correctionLines(items: readonly PayslipItemRecord[], corrections: readonly MonthCorrection[], basicAccountId: string | undefined, limits: typeof NO_LIMIT = NO_LIMIT): PayslipDraftLine[] {
  /** What is given back makes room for what is taken. */
  const given = (some: readonly MonthCorrection[]) => addMinor(some.filter((entry) => entry.amountMinor > 0).map((entry) => entry.amountMinor));
  let left = limits.payMinor + given(corrections), share = limits.takeBackMinor + given(corrections.filter((entry) => !entry.isOwn));
  return corrections.flatMap((entry): PayslipDraftLine[] => {
    const back = entry.amountMinor > 0;
    const item = itemOfKind(items, back ? "salary_difference" : "unpaid_leave");
    const accountId = item?.accountId ?? basicAccountId;
    const owed = Math.abs(entry.amountMinor);
    const amountMinor = back ? owed : Math.min(owed, Math.max(0, entry.isOwn ? left : Math.min(left, share)));
    if (!back) left -= amountMinor;
    if (!back && !entry.isOwn) share -= amountMinor;
    if (!amountMinor || !accountId) return [];
    const micros = entry.reason === "leave" ? Math.round((entry.micros! * amountMinor) / owed) : null;
    return [{
      itemId: item?.id ?? null, itemKind: item?.kind ?? null, type: back ? "earnings" : "deduction", description: amountMinor === owed ? correctionText(entry) : `Part of: ${correctionText(entry)}`,
      accountId, amountMinor, quantityMicros: micros, advanceId: null, correctsPeriod: entry.period,
    }];
  });
}

/** Hours of overtime typed for a month whose salary has no basic any more: worth nothing until somebody enters an amount. */
export const overtimeWithoutAmount = ({ employee, items, entries, paidApart }: Pick<MonthPay, "employee" | "items" | "entries" | "paidApart">) => (basicOf(employee.payItems) ? [] : items.flatMap((item) => {
  const typed = entries?.items.get(item.id);
  return typed?.hoursMicros && !typed.amountMinor && !paidApart?.has(item.id) ? [{ itemId: item.id, text: `${item.name}, ${hoursText(typed.hoursMicros)}: enter the amount.` }] : [];
}));

/** The month's pay without advances: salary, what was typed, days of unpaid leave, and what earlier months are still owed or owe. */
export function payLines({ employee, period, items, entries, leaveMicros, paidApart, difference, earlier = [], final, tookBackMinor = 0 }: MonthPay): PayslipDraftLine[] {
  const itemOf = new Map(items.map((item) => [item.id, item]));
  const leaveItem = itemOfKind(items, "unpaid_leave");
  const typed = [...entries?.items ?? []].filter(([itemId]) => itemId !== leaveItem?.id && itemOf.has(itemId) && !paidApart?.has(itemId));
  const replaced = new Set(typed.map(([itemId]) => itemId));
  const lines = [
    ...salaryLines(employee, period).filter((line) => !replaced.has(line.itemId!) && !paidApart?.has(line.itemId!)),
    ...typed.map(([itemId, { amountMinor, hoursMicros, note }]): PayslipDraftLine => {
      const item = itemOf.get(itemId)!;
      const name = hoursMicros ? `${item.name}, ${hoursText(hoursMicros)}` : item.name;
      const worth = amountMinor || (hoursMicros && item.rateBasisPoints ? overtimeMinor(basicOf(employee.payItems), hoursMicros, item.rateBasisPoints) : 0);
      return { itemId, itemKind: item.kind, type: item.type, description: note ? `${name}: ${note}` : name, accountId: item.accountId, amountMinor: worth, quantityMicros: hoursMicros || null, advanceId: null };
    }).filter((line) => line.amountMinor > 0),
  ];
  lines.push(...differenceLine(items, difference).filter((line) => !replaced.has(line.itemId!) && !paidApart?.has(line.itemId!)));
  const daysMicros = entries?.unpaidDaysMicros ?? recordedDays(leaveMicros, employee, period);
  if (leaveItem && daysMicros > 0 && !paidApart?.has(leaveItem.id)) {
    // Never more than the month pays in salary, also when a part of it was left out.
    const salaryMinor = addMinor(lines.filter((line) => line.type === "earnings" && employee.payItems.some((item) => item.itemId === line.itemId)).map((line) => line.amountMinor));
    const amountMinor = Math.min(salaryMinor, unpaidLeaveMinor(leavePayOf(employee, period), daysMicros / 1_000_000));
    if (amountMinor > 0) lines.push({ itemId: leaveItem.id, itemKind: leaveItem.kind, type: leaveItem.type, description: `${leaveItem.name} (${daysText(daysMicros)})`, accountId: leaveItem.accountId, amountMinor, quantityMicros: daysMicros, advanceId: null });
  }
  const limits = final ? undefined : { payMinor: netOf(lines) - tookBackMinor, takeBackMinor: takeBackLimit(wageOf(lines).wageMinor) - tookBackMinor };
  lines.push(...correctionLines(items, earlier.map((entry) => (entry.period === period ? { ...entry, isOwn: true } : entry)), basicAccountOf(employee), limits));
  return earningsFirst(lines);
}
export const basicAccountOf = (employee: Pick<PaidEmployee, "payItems">) => employee.payItems.find((item) => item.kind === "basic")?.accountId;

/** The whole payslip of a month, advances included. */
export function monthLines(pay: MonthPay, advances: readonly OpenAdvance[]): PayslipDraftLine[] {
  const lines = payLines(pay);
  return [...lines, ...advanceLines(advances, lines, itemOfKind(pay.items, "advance")?.id ?? null, { typed: pay.entries?.advances, period: pay.period })];
}

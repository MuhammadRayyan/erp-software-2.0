import { addDaysIso, daysBetweenIso } from "@/core/dates";
import { formatDate } from "@/core/format";

/** Annual leave earned, taken and left (browser-safe: the window that sets a balance works it out for the day it is given). */

const addMonths = (date: string, months: number) => {
  const [year, month, day] = date.split("-").map(Number);
  const last = new Date(Date.UTC(year, month - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + months, Math.min(day, last))).toISOString().slice(0, 10);
};
const perDay = (days: number, daysAYear: number) => Math.round((days * daysAYear * 1_000_000) / 365);

/** Annual leave earned from joining up to and including a day, in millionths of a day. */
export function earnedLeaveMicros(joined: string, until: string, daysAYear: number) {
  const yearDone = addMonths(joined, 12);
  // Two days a month from the sixth month on (of 30 a year), then the whole first year at its end.
  if (until < addDaysIso(yearDone, -1)) {
    let months = 0;
    while (addDaysIso(addMonths(joined, months + 1), -1) <= until) months += 1;
    return months < 6 ? 0 : Math.round((months * 2 * daysAYear * 1_000_000) / 30);
  }
  return daysAYear * 1_000_000 + perDay(daysBetweenIso(yearDone, until) + 1, daysAYear);
}

/** Leave lies inside the time of employment: what stands in the way of a first and last day, for the field it belongs to. */
export function outsideEmployment({ name, joiningDate, leavingDate }: { name: string; joiningDate: string | null; leavingDate: string | null }, fromDate: string, toDate: string): { fromDate?: string; toDate?: string } {
  return {
    ...(joiningDate && fromDate && fromDate < joiningDate ? { fromDate: `${name} joined on ${formatDate(joiningDate)}.` } : {}),
    ...(leavingDate && toDate && toDate > leavingDate ? { toDate: `The last working day of ${name} is ${formatDate(leavingDate)}.` } : {}),
  };
}

export type LeaveEmployee = { id: string; joiningDate: string | null; leavingDate: string | null; annualLeaveDays: number; createdAt: string };
/** What the balance counts of the leave recorded for one employee, oldest first. */
export type LeaveEntry = { type: string; fromDate: string; daysMicros: number };
/** Days a posted payslip paid out in place of leave. */
export type LeavePaidOut = { date: string; micros: number };

export type LeaveBalance = {
  /** The day the balance counts from: joining, or the day a balance was entered for. */
  since: string;
  openingMicros: number;
  earnedMicros: number;
  takenMicros: number;
  /** Entered for days still to come. */
  bookedMicros: number;
  paidOutMicros: number;
  leftMicros: number;
};

/** Where counting starts on a day: the balance entered last, or joining; null while the leave taken before is not known. */
function startOf(employee: LeaveEmployee, entries: readonly LeaveEntry[], until: string) {
  const joined = employee.joiningDate;
  const opening = entries.findLast((entry) => entry.type === "balance" && entry.fromDate <= until);
  const known = [until, entries.find((entry) => entry.type === "annual")?.fromDate, employee.createdAt.slice(0, 10)].some((date) => date && joined && date < addMonths(joined, 12));
  if (!opening && (!joined || joined > until || !known)) return null;
  const since = opening?.fromDate ?? joined!;
  // A balance holds what was earned up to its day, and none of the leave from that day on.
  const earnedMicros = !joined || joined > since ? perDay(daysBetweenIso(since, until), employee.annualLeaveDays)
    : earnedLeaveMicros(joined, until, employee.annualLeaveDays) - (opening ? earnedLeaveMicros(joined, since, employee.annualLeaveDays) : 0);
  // Leave entered for days after they left is not taken any more.
  const taken = entries.filter((entry) => entry.type === "annual" && entry.fromDate >= since && !(employee.leavingDate && entry.fromDate > employee.leavingDate));
  return { since, openingMicros: opening?.daysMicros ?? 0, earnedMicros, taken };
}
const daysOf = (entries: readonly LeaveEntry[]) => entries.reduce((total, entry) => total + entry.daysMicros, 0);
const paidOf = (paidOut: readonly LeavePaidOut[]) => paidOut.reduce((total, entry) => total + entry.micros, 0);

/** What is left on a day, with leave booked for later taken off; null when it can't be told. */
export function leaveBalanceOf(employee: LeaveEmployee, entries: readonly LeaveEntry[], paidOut: readonly LeavePaidOut[], asOf: string): LeaveBalance | null {
  const start = startOf(employee, entries, employee.leavingDate && employee.leavingDate < asOf ? employee.leavingDate : asOf);
  if (!start) return null;
  const { since, openingMicros, earnedMicros, taken } = start;
  const [takenMicros, bookedMicros] = [daysOf(taken.filter((entry) => entry.fromDate <= asOf)), daysOf(taken.filter((entry) => entry.fromDate > asOf))];
  const paidOutMicros = paidOf(paidOut.filter((entry) => entry.date >= since));
  return { since, openingMicros, earnedMicros, takenMicros, bookedMicros, paidOutMicros, leftMicros: openingMicros + earnedMicros - takenMicros - bookedMicros - paidOutMicros };
}

/**
 * The days left at the start of a day, which is what a balance entered for it
 * means: leave from that day on, booked leave among it, comes off afterwards.
 * Entered unchanged, it changes nothing.
 */
export function leaveAtStartOf(employee: LeaveEmployee, entries: readonly LeaveEntry[], paidOut: readonly LeavePaidOut[], day: string): number | null {
  const start = startOf(employee, entries, day);
  if (!start) return null;
  return start.openingMicros + start.earnedMicros - daysOf(start.taken.filter((entry) => entry.fromDate < day)) - paidOf(paidOut.filter((entry) => entry.date >= start.since && entry.date < day));
}

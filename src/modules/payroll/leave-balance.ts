import { addDaysIso, daysBetweenIso } from "@/core/dates";
import { formatDate } from "@/core/format";

/** Annual leave earned, taken and left (browser-safe: the window that sets a balance works it out for the day it is given). */

const addMonths = (date: string, months: number) => {
  const [year, month, day] = date.split("-").map(Number);
  const last = new Date(Date.UTC(year, month - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + months, Math.min(day, last))).toISOString().slice(0, 10);
};
const DAY = 1_000_000;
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

/**
 * The same with unpaid leave taken off the service (Labour Law, Article 33(2)),
 * as gratuity has it: whole days of it, as recorded. Without a joining date it is
 * counted from `since`.
 */
function earnedUntil(employee: LeaveEmployee, entries: readonly LeaveEntry[], since: string, until: string) {
  const { joiningDate: joined, annualLeaveDays } = employee;
  const unpaid = Math.floor(entries.reduce((days, entry) => (entry.type === "unpaid" ? days + leaveDaysBetween(entry, joined, until) : days), 0) / DAY);
  const served = addDaysIso(until, -unpaid);
  return joined ? earnedLeaveMicros(joined, served, annualLeaveDays) : perDay(daysBetweenIso(since, served), annualLeaveDays);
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
export type LeavePaidOut = { date: string; micros: number; /** On a final payslip: the date is the last working day. */ isFinal?: boolean };

/**
 * Days of a leave that fall in a stretch of days, open at an end given as
 * null. Entered with fewer days than the calendar has, they are the first ones.
 */
export function leaveDaysBetween(leave: Pick<LeaveEntry, "fromDate" | "daysMicros">, from: string | null, until: string | null) {
  const before = from && from > leave.fromDate ? daysBetweenIso(leave.fromDate, from) * DAY : 0;
  const upTo = until === null ? leave.daysMicros : Math.min(leave.daysMicros, (daysBetweenIso(leave.fromDate, until) + 1) * DAY);
  return Math.max(0, upTo - before);
}

/** A balance entered for a day still to come, and the leave booked from that day on. */
export type LaterBalance = { since: string; openingMicros: number; bookedMicros: number; leftMicros: number };
export type LeaveBalance = {
  /** The day the balance counts from: joining, or the day a balance was entered for (`isSet`), which may still be to come. */
  since: string;
  isSet: boolean;
  openingMicros: number;
  earnedMicros: number;
  takenMicros: number;
  /** Entered for days still to come. */
  bookedMicros: number;
  paidOutMicros: number;
  leftMicros: number;
  /** Balances that take its place on a later day. */
  later: LaterBalance[];
};

const dayBefore = (day: string) => addDaysIso(day, -1);
const daysOf = (entries: readonly LeaveEntry[], from: string, until: string | null) => entries.reduce((total, entry) => (entry.type === "annual" ? total + leaveDaysBetween(entry, from, until) : total), 0);
/** `finalFrom`: from when on final payslips count, when that is earlier. */
const paidOf = (paidOut: readonly LeavePaidOut[], from: string, until: string | null, finalFrom = from) =>
  paidOut.reduce((total, entry) => (entry.date >= (entry.isFinal ? finalFrom : from) && (!until || entry.date <= until) ? total + entry.micros : total), 0);

/**
 * Where counting starts on a day, and the balances entered for later ones. It
 * starts at the balance entered last, or at joining. While the leave taken
 * before is not known, the first balance still to come says what there is; null
 * without one. A balance before joining (somebody employed again) or after the
 * last working day says nothing, but for one of the very next day: what is left
 * at its start is left at the end of the last one.
 */
function startOf(employee: LeaveEmployee, entries: readonly LeaveEntry[], until: string) {
  const { joiningDate: joined, leavingDate } = employee;
  const balances = entries.filter((entry) => entry.type === "balance" && !(joined && entry.fromDate < joined) && !(leavingDate && entry.fromDate > leavingDate));
  let index = balances.findLastIndex((entry) => entry.fromDate <= until);
  const isKnown = [until, entries.find((entry) => entry.type === "annual")?.fromDate, employee.createdAt.slice(0, 10)].some((date) => date && joined && date < addMonths(joined, 12));
  if (index < 0 && !isKnown) index = 0;
  const nextDay = leavingDate && addDaysIso(leavingDate, 1);
  const opening = balances[index] ?? (isKnown ? undefined : entries.findLast((entry) => entry.type === "balance" && entry.fromDate === nextDay));
  if (!opening && !isKnown) return null;
  const since = opening?.fromDate ?? joined!;
  // A balance holds what was earned up to its day, and none of the leave from that day on.
  const earnedMicros = until < since ? 0 : earnedUntil(employee, entries, since, until) - (opening ? earnedUntil(employee, entries, since, since) : 0);
  const later = balances.slice(index + 1);
  // Leave from the day of the next balance on comes off that one; none is taken after somebody left.
  // While nothing else was known, a final payslip on the day before paid out these very days.
  const paidFrom = opening && index <= 0 && !isKnown ? dayBefore(since) : since;
  return { since, paidFrom, isSet: Boolean(opening), openingMicros: opening?.daysMicros ?? 0, earnedMicros, later, until: later.length ? dayBefore(later[0].fromDate) : leavingDate };
}

/** What is left on a day, with leave booked for later taken off; null when it can't be told. */
export function leaveBalanceOf(employee: LeaveEmployee, entries: readonly LeaveEntry[], paidOut: readonly LeavePaidOut[], asOf: string): LeaveBalance | null {
  const start = startOf(employee, entries, employee.leavingDate && employee.leavingDate < asOf ? employee.leavingDate : asOf);
  if (!start) return null;
  const { since, isSet, openingMicros, earnedMicros, until, paidFrom } = start;
  // Leave that has begun is taken, all of it.
  const isTaken = (entry: LeaveEntry) => since <= asOf && entry.fromDate <= asOf;
  const [takenMicros, bookedMicros] = [entries.filter(isTaken), entries.filter((entry) => !isTaken(entry))].map((some) => daysOf(some, since, until));
  const paidOutMicros = paidOf(paidOut, since, until, paidFrom);
  const later = start.later.map((entry, index, all): LaterBalance => {
    const last = all[index + 1] ? dayBefore(all[index + 1].fromDate) : employee.leavingDate;
    const booked = daysOf(entries, entry.fromDate, last);
    return { since: entry.fromDate, openingMicros: entry.daysMicros, bookedMicros: booked, leftMicros: entry.daysMicros - booked - paidOf(paidOut, entry.fromDate, last) };
  });
  return { since, isSet, openingMicros, earnedMicros, takenMicros, bookedMicros, paidOutMicros, leftMicros: openingMicros + earnedMicros - takenMicros - bookedMicros - paidOutMicros, later };
}

/**
 * The days left at the start of a day, which is what a balance entered for it
 * means: leave from that day on, booked leave among it, comes off afterwards.
 * Entered unchanged, it changes nothing.
 */
export function leaveAtStartOf(employee: LeaveEmployee, entries: readonly LeaveEntry[], paidOut: readonly LeavePaidOut[], day: string): number | null {
  const start = startOf(employee, entries, day);
  if (!start || start.since > day) return null;
  return start.openingMicros + start.earnedMicros - daysOf(entries, start.since, dayBefore(day)) - paidOf(paidOut, start.since, dayBefore(day), start.paidFrom);
}

/** Annual leave before the day the sum counts from: the balance that holds its days, and how many of them. */
export function heldInBalance(employee: LeaveEmployee, entries: readonly LeaveEntry[], balance: LeaveBalance | null, leave: LeaveEntry) {
  if (leave.type !== "annual" || !balance?.isSet || leave.fromDate < (employee.joiningDate ?? "")) return null;
  const day = entries.filter((entry) => entry.type === "balance" && entry.fromDate > leave.fromDate && entry.fromDate <= balance.since).map((entry) => entry.fromDate).sort()[0];
  return day ? { day, micros: leaveDaysBetween(leave, null, dayBefore(day)) } : null;
}

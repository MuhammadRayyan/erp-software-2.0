import { addDaysIso, daysBetweenIso, isDateOnly } from "@/core/dates";
import { countLabel, formatDate } from "@/core/format";

/** A return is due 28 days after its period ends. */
export const vatDueDate = (endDate: string) => (isDateOnly(endDate) ? addDaysIso(endDate, 28) : "");

const monthOf = (iso: string, withYear = true) => formatDate(iso, withYear ? { month: "short", year: "numeric" } : { month: "short" });

const datesOf = (startDate: string, endDate: string) => `${formatDate(startDate)} – ${formatDate(endDate)}`;
/** Its name is nothing but its dates, so they needn't be said beside it. */
export const namedByDates = (period: { period_reference: string; start_date: string; end_date: string }) => period.period_reference === datesOf(period.start_date, period.end_date);

/** What a VAT period is called when nobody gives it a name: "Q4 2026", "Dec 2026", "Feb – Apr 2026" (the FTA's quarters needn't start in January). */
export function vatPeriodName(startDate: string, endDate: string): string {
  if (!isDateOnly(startDate) || !isDateOnly(endDate) || endDate < startDate) return "";
  const [fromYear, fromMonth, fromDay] = startDate.split("-").map(Number);
  const [toYear, toMonth] = endDate.split("-").map(Number);
  if (fromDay !== 1 || !addDaysIso(endDate, 1).endsWith("-01")) return datesOf(startDate, endDate);
  const months = (toYear - fromYear) * 12 + toMonth - fromMonth + 1;
  if (months === 1) return monthOf(startDate);
  if (months === 3 && fromMonth % 3 === 1) return `Q${(fromMonth + 2) / 3} ${fromYear}`;
  if (months === 12 && fromMonth === 1) return String(fromYear);
  return `${monthOf(startDate, fromYear !== toYear)} – ${monthOf(endDate)}`;
}

type StatusTone = "neutral" | "info" | "success" | "warning" | "danger";
type Badge = { label: string; tone: StatusTone };

/**
 * What a VAT period says about itself: "To file" or "Overdue by 62 days" until
 * it is finalized, with how far it is beside it. A return that was filed and
 * reopened is not overdue, also once it is prepared again: it was filed.
 */
export function vatPeriodBadges(period: { status: string; filing_due_date: string; filed_at: string | null }, today: string): Badge[] {
  if (period.status === "filed_externally") return [{ label: "Filed", tone: "success" }];
  if (period.status === "finalized") return [{ label: "Finalized", tone: "info" }];
  const prepared: Badge[] = period.status === "prepared" ? [{ label: "Prepared", tone: "neutral" }] : [];
  if (period.filed_at) return [{ label: "Reopened after filing", tone: "warning" }, ...prepared];
  const late = daysBetweenIso(period.filing_due_date, today);
  return [
    late > 0 ? { label: `Overdue by ${countLabel(late, "day")}`, tone: "danger" } : { label: "To file", tone: "neutral" },
    ...prepared,
    ...(period.status === "reopened" ? [{ label: "Reopened", tone: "neutral" } as const] : []),
  ];
}

/** Its status in one line, for the PDF and the CSV. */
export const vatPeriodStatusText = (period: Parameters<typeof vatPeriodBadges>[0], today: string) => vatPeriodBadges(period, today).map((badge) => badge.label).join(", ");

/**
 * How a filed return that shows too little VAT is put right: Cabinet Decision
 * 74 of 2023, Article 10, as amended by Cabinet Decision 17 of 2026 (from
 * 1 April 2026), read on tax.gov.ae on 29 December 2026.
 */
export const FILED_TOO_LITTLE = "If too little VAT was filed: up to AED 10,000, add an adjustment to your next return. More than that, make a voluntary disclosure on EmaraTax within 20 business days.";

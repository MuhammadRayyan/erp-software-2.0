import "server-only";

import { redirect } from "next/navigation";
import { getBusinessTodayIso } from "@/core/format";
import { REPORT_PERIOD_KEY, storedPeriod } from "@/lib/period-presets";
import { listPreferences } from "@/modules/preferences/preference-service";

/** The period reports open on: the one this person chose last, else this financial year. */
export function reportStartPeriod(businessId: string, userId: string, startMonth: number) {
  const { from, to } = storedPeriod(listPreferences(businessId, userId)[REPORT_PERIOD_KEY], getBusinessTodayIso(), startMonth);
  return { dateFrom: from, dateTo: to };
}

/**
 * A report opened without dates goes to the period of `reportStartPeriod`, in
 * its address, so its files, windows and links count the same days. Empty
 * dates in the address (`dateFrom=`) mean all of them: a link to a figure of
 * all time says so.
 */
export function openWithPeriod(business: { id: string; financialYearStartMonth: number }, userId: string, path: string, query: Record<string, unknown>) {
  if (query.dateFrom !== undefined || query.dateTo !== undefined) return;
  const given = Object.entries(query).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "");
  redirect(`/b/${business.id}/reports/${path}?${new URLSearchParams([...given, ...Object.entries(reportStartPeriod(business.id, userId, business.financialYearStartMonth))])}`);
}

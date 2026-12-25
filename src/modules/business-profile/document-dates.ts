import type Database from "better-sqlite3";
import { formatDate, type DateFormatPattern } from "@/core/format";

/** Writes dates the way the business wants them on what it prints and emails (Settings → Business profile). */
export function documentDates(sqlite: Database.Database): (value?: string | null) => string {
  const format = sqlite.prepare("SELECT date_format FROM business_profile WHERE id = 'default'").pluck().get() as DateFormatPattern | undefined;
  return (value) => formatDate(value, format ?? "DD MMM YYYY");
}

import "server-only";

import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { formatDate, getBusinessDateIso, getBusinessTodayIso } from "@/core/format";
import { CHANGED_AFTER_OPENING } from "@/lib/save-failure";

/** For an edit page: what its form sends back as `version`. Read it together with the record. */
export function recordVersion(businessId: string, userId: string, table: string, id: string): string | undefined {
  return getBusinessDb(businessId, userId).sqlite.prepare(`SELECT updated_at FROM ${table} WHERE id = ?`).pluck().get(id) as string | undefined;
}

/** Refuses a save because the record is not the one the form was opened with: who changed it, and when (`since`: the time of the change, if the record keeps one). The form keeps what was typed. */
export function refuseChanged(sqlite: Database.Database, id: string, noun: string, since = ""): never {
  // "Find & recode" is one entry in the log for all the documents it changed.
  const last = sqlite.prepare(`
    SELECT user_name AS name, created_at AS at FROM activity_logs
    WHERE (entity_id = @id OR (entity_type = 'recode' AND instr(details_json, @id) > 0)) AND created_at >= @since
    ORDER BY created_at DESC LIMIT 1
  `).get({ id, since }) as { name: string; at: string } | undefined;
  if (!last) throw new Error(`This ${noun} was changed ${CHANGED_AFTER_OPENING}.`);
  const time = formatDate(last.at, { timeStyle: "short" });
  const when = getBusinessDateIso(last.at) === getBusinessTodayIso() ? `at ${time}` : `on ${formatDate(last.at)} at ${time}`;
  throw new Error(`${last.name} changed this ${noun} ${when}, ${CHANGED_AFTER_OPENING}.`);
}

/**
 * Two people, or two tabs, on one record: the second save is refused instead
 * of undoing the first. Call it inside the save's transaction, before anything
 * is written. `opened`: the record's `updated_at` when the form was opened;
 * without one (an import, posting a draft as it is) nothing is checked.
 */
export function assertUnchanged(sqlite: Database.Database, table: string, id: string, opened: string | undefined, noun: string): void {
  if (!opened) return;
  const row = sqlite.prepare(`SELECT updated_at AS version FROM ${table} WHERE id = ?`).get(id) as { version: string } | undefined;
  if (row && row.version !== opened) refuseChanged(sqlite, id, noun, row.version);
}

import { existsSync } from "node:fs";
import Database from "better-sqlite3";
import { getBusinessPaths } from "@/core/db/paths";
import { getSystemDb } from "@/core/db/system";
import { businesses } from "@/core/db/system-schema";
import { holdWaitingEInvoices } from "./outbox/unsent";

export type RestoreSanitizeResult = {
  /** Documents that were queued or in flight in the source business and are now held. */
  heldDocuments: number;
  /** Background e-invoicing jobs cancelled in the copy. */
  cancelledJobs: number;
  /** Other businesses that use the same TRN (the copy must not submit as them). */
  sameTrnBusinesses: string[];
};

/**
 * A restored backup is a copy of another business: it must never transmit
 * e-invoices as that business. Runs after the restored database is migrated:
 * disables the provider connection and drops its credentials, holds documents
 * that were waiting to be sent, cancels their jobs, and reports other
 * businesses with the same TRN so the user is warned.
 */
export function sanitizeRestoredEInvoicing(sqlite: Database.Database, restoredBusinessId: string, visibleBusinessIds: ReadonlySet<string>): RestoreSanitizeResult {
  const now = new Date();
  const { heldDocuments, cancelledJobs } = sqlite.transaction(() => {
    sqlite.prepare(`
      UPDATE business_einvoice_settings
      SET enabled = 0, asp_environment = 'disabled', asp_credentials = NULL, updated_at = ?
      WHERE id = 'default'
    `).run(now.toISOString());
    return holdWaitingEInvoices(sqlite, {
      reason: "Restored from a backup: not sent. Review before submitting from this business.",
      jobReason: "Cancelled: business restored from a backup",
      jobs: "all",
    }, now);
  }).immediate();

  const trn = (sqlite.prepare("SELECT trn FROM business_tax_settings WHERE id = 'default'").get() as { trn: string | null } | undefined)?.trn;
  return { heldDocuments, cancelledJobs, sameTrnBusinesses: trn ? businessesUsingTrn(trn, restoredBusinessId, visibleBusinessIds) : [] };
}

/** Names of the businesses the person can open whose tax settings carry `trn` (another account's are never named). Read-only, no migration. */
function businessesUsingTrn(trn: string, excludeBusinessId: string, visibleBusinessIds: ReadonlySet<string>) {
  const matches: string[] = [];
  for (const business of getSystemDb().select().from(businesses).all()) {
    if (business.id === excludeBusinessId || !visibleBusinessIds.has(business.id) || business.status === "trash") continue;
    const file = getBusinessPaths(business.directoryKey).database;
    if (!existsSync(file)) continue;
    let other: Database.Database | null = null;
    try {
      other = new Database(file, { readonly: true, fileMustExist: true });
      const row = other.prepare("SELECT trn FROM business_tax_settings WHERE id = 'default'").get() as { trn: string | null } | undefined;
      if (row?.trn === trn) matches.push(business.name);
    } catch {
      // A database that cannot be read here is skipped; the warning is advisory.
    } finally {
      other?.close();
    }
  }
  return matches;
}

import "server-only";

import type Database from "better-sqlite3";
import { APPROVAL_ENTITY_CONFIG } from "./approval-constants";

/**
 * The approval process (rules, "always needs approval", the queue) is put away
 * for now: hidden and without effect unless the server runs with
 * ERP_APPROVALS=on. Nothing else reads the setting; the browser gets the
 * answer with `useApprovalPolicy`.
 */
export const approvalsEnabled = () => process.env.ERP_APPROVALS === "on";

/**
 * While approvals are off nobody can decide on a document that waits for one,
 * so it is a draft again. Run whenever a business file is opened or restored;
 * it writes only when something waits.
 */
export function returnWaitingDocumentsToDraft(sqlite: Database.Database) {
  if (approvalsEnabled()) return;
  const documents = Object.values(APPROVAL_ENTITY_CONFIG);
  const waits = (table: string, column: string, status: string) => sqlite.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ? LIMIT 1`).get(status) !== undefined;
  if (!waits("approval_requests", "status", "pending") && !documents.some(({ table, statusColumn }) => waits(table, statusColumn, "pending_approval"))) return;
  sqlite.transaction(() => {
    for (const { table, statusColumn } of documents) {
      sqlite.prepare(`UPDATE ${table} SET ${statusColumn} = 'draft' WHERE ${statusColumn} = 'pending_approval'`).run();
    }
    sqlite.prepare("UPDATE approval_requests SET status = 'withdrawn', decided_at = ?, decision_note = 'Approvals are switched off' WHERE status = 'pending'").run(new Date().toISOString());
  }).immediate();
}

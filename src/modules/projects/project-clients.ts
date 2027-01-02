import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { assertSavePermission } from "@/core/permissions/mutation-permissions";
import type { PermissionScope } from "@/core/permissions/module-access";
import { recordActivity } from "@/modules/activity-log/activity-log-service";

/** Who changed a project's clients: for its history, and for a form that was open meanwhile (`refuseChanged`). */
export function recordClientChange(sqlite: Database.Database, businessId: string, userId: string, project: { id: string; code: string }, customerId: string, change: "Made" | "Added" | "Removed") {
  const customer = sqlite.prepare("SELECT name FROM customers WHERE id = ?").pluck().get(customerId) as string;
  const what = { Made: `Made "${customer}" the primary client of`, Added: `Added client "${customer}" to`, Removed: `Removed client "${customer}" from` }[change];
  recordActivity(businessId, {
    userId, action: "updated", entityType: "project", entityId: project.id, entityNumber: project.code,
    summary: `${what} project ${project.code}`, details: { customerId }, sqlite,
  });
}

/**
 * A customer's document on a project of other customers makes the customer a
 * co-client of it. A project nobody is on stays open to everyone. Call inside
 * the transaction that saves the document; `saving` is what the person saves
 * (its module, and its id when it is there already), and that right is what
 * allows the change to the project.
 */
export function addCustomerToProjects(
  sqlite: Database.Database, businessId: string, userId: string, customerId: string, projectIds: readonly (string | null | undefined)[],
  saving: { module: PermissionScope; id?: string | null },
) {
  const ids = [...new Set(projectIds.filter((id): id is string => Boolean(id)))];
  if (!ids.length) return;
  const projects = sqlite.prepare(`
    SELECT p.id, p.code FROM projects p
    WHERE p.id IN (SELECT value FROM json_each(@ids)) AND p.customer_id IS NOT @customerId
      AND (p.customer_id IS NOT NULL OR EXISTS (SELECT 1 FROM project_customers pc WHERE pc.project_id = p.id))
      AND NOT EXISTS (SELECT 1 FROM project_customers pc WHERE pc.project_id = p.id AND pc.customer_id = @customerId)
  `).all({ ids: JSON.stringify(ids), customerId }) as { id: string; code: string }[];
  if (!projects.length) return;
  assertSavePermission(businessId, userId, saving.module, saving.id);
  const now = new Date().toISOString();
  const add = sqlite.prepare(`
    INSERT INTO project_customers (id, project_id, customer_id, role, billing_percentage, is_primary, notes, created_at, updated_at)
    VALUES (?, ?, ?, 'co_client', NULL, 0, NULL, ?, ?)
  `);
  for (const project of projects) {
    add.run(randomUUID(), project.id, customerId, now, now);
    recordClientChange(sqlite, businessId, userId, project, customerId, "Added");
  }
}

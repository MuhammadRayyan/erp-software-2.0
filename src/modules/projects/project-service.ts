import { assertUnchanged } from "@/modules/shared/record-version";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { cache } from "react";
import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { minorToInput, parseMoneyToMinor } from "@/modules/accounting/calculations/money";
import { allocateNumber } from "@/modules/accounting/services/numbering-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import {
  projectInputSchema,
  projectCustomerInputSchema,
  type ProjectInput,
  type ProjectStatus,
  type ProjectCustomerRole,
  type ProjectCustomerInput,
} from "./project-input";
import {
  projectInvoiceFigures,
  projectInvoiceTotals,
  type ProjectInvoiceFigures,
} from "./project-figures";
import { andList } from "@/lib/and-list";
import { marginPercent } from "./project-summary";
import { addCustomerToProjects, recordClientChange } from "./project-clients";
import { removeStoredFiles } from "@/modules/attachments/document-attachment-service";

/**
 * Customer documents that can carry a project on the header or on a line.
 * One list for every check that asks which customers a project has dealt with.
 */
const CUSTOMER_DOCUMENTS = [
  { table: "sales_quotes", lines: "sales_quote_lines", parent: "quote_id" },
  { table: "sales_orders", lines: "sales_order_lines", parent: "order_id" },
  { table: "sales_invoices", lines: "sales_invoice_lines", parent: "invoice_id" },
  { table: "sales_credit_notes", lines: "sales_credit_note_lines", parent: "credit_note_id" },
  { table: "delivery_notes", lines: "delivery_note_lines", parent: "delivery_note_id" },
] as const;

/** `customer_id` of every customer document on the project (named parameter `@projectId`). */
const PROJECT_CUSTOMER_DOCUMENTS_SQL = CUSTOMER_DOCUMENTS.map(({ table, lines, parent }) => `
  SELECT d.customer_id FROM ${table} d
  WHERE d.project_id = @projectId OR EXISTS (SELECT 1 FROM ${lines} l WHERE l.${parent} = d.id AND l.project_id = @projectId)`,
).join("\n  UNION ALL");

/**
 * Pro formas (and their lines) name a project only as a label: they count for
 * nothing on it and never keep it from being deleted. Deleting the project
 * clears their project instead (owner rule 2026-12-19: a pro forma is linked
 * to nothing).
 */
export const PROJECT_LABEL_TABLES = [
  "sales_proformas", "sales_proforma_lines",
  "purchase_proformas", "purchase_proforma_lines",
] as const;

/** What belongs to the project itself and goes with it: its clients, notes and files. */
export const PROJECT_OWN_TABLES = ["project_customers", "project_notes", "project_attachments"] as const;

/** Documents that keep a project from being deleted: their table, its lines, and what they are called. */
const PROJECT_DOCUMENTS: { table: string; lines?: string; parent?: string; noun: [string, string] }[] = [
  { table: "sales_quotes", lines: "sales_quote_lines", parent: "quote_id", noun: ["sales quote", "sales quotes"] },
  { table: "sales_orders", lines: "sales_order_lines", parent: "order_id", noun: ["sales order", "sales orders"] },
  { table: "sales_invoices", lines: "sales_invoice_lines", parent: "invoice_id", noun: ["sales invoice", "sales invoices"] },
  { table: "sales_credit_notes", lines: "sales_credit_note_lines", parent: "credit_note_id", noun: ["credit note", "credit notes"] },
  { table: "delivery_notes", lines: "delivery_note_lines", parent: "delivery_note_id", noun: ["delivery note", "delivery notes"] },
  { table: "purchase_quotes", lines: "purchase_quote_lines", parent: "quote_id", noun: ["purchase quote", "purchase quotes"] },
  { table: "purchase_orders", lines: "purchase_order_lines", parent: "purchase_order_id", noun: ["purchase order", "purchase orders"] },
  { table: "purchase_invoices", lines: "purchase_invoice_lines", parent: "purchase_invoice_id", noun: ["purchase invoice", "purchase invoices"] },
  { table: "debit_notes", lines: "debit_note_lines", parent: "debit_note_id", noun: ["debit note", "debit notes"] },
  { table: "goods_receipts", lines: "goods_receipt_lines", parent: "goods_receipt_id", noun: ["goods receipt", "goods receipts"] },
  { table: "stock_adjustments", noun: ["stock adjustment", "stock adjustments"] },
  { table: "", lines: "inbound_einvoice_lines", parent: "inbound_document_id", noun: ["received e-invoice", "received e-invoices"] },
  { table: "", lines: "bank_transaction_lines", parent: "bank_transaction_id", noun: ["other receipt or payment", "other receipts and payments"] },
  { table: "", lines: "manual_journal_lines", parent: "manual_journal_id", noun: ["journal entry", "journal entries"] },
];
/** Only there because one of the documents above is, or was. */
const PROJECT_POSTINGS = ["inventory_movements", "journal_lines", "tax_entries"] as const;

/** Every table whose rows keep a project from being deleted. */
export const PROJECT_REFERENCE_TABLES: string[] = [...PROJECT_DOCUMENTS.flatMap(({ table, lines }) => [table, lines ?? ""].filter(Boolean)), ...PROJECT_POSTINGS];

export type ProjectListRow = {
  id: string;
  code: string;
  name: string;
  customerId: string | null;
  customerName: string | null;
  coClientCount: number;
  coClientNames: string | null;
  customerRole: ProjectCustomerRole | null;
  status: ProjectStatus;
  startDate: string | null;
  targetEndDate: string | null;
  revenueMinor: number;
  costMinor: number;
  profitMinor: number;
};

export type ProjectCustomerSummary = {
  id: string;
  projectId: string;
  customerId: string;
  customerName: string;
  customerEmail: string | null;
  customerPhone: string | null;
  role: ProjectCustomerRole;
  billingPercentage: number | null;
  isPrimary: boolean;
  notes: string | null;
  /** Invoiced less credit notes, VAT included. */
  invoicedMinor: number;
  collectedMinor: number;
  outstandingMinor: number;
  createdAt: string;
};

export function listProjects(businessId: string, userId: string, customerId?: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const values = customerId ? [customerId, customerId, customerId] : [];
  const rows = sqlite.prepare(`
    WITH actuals AS (
      SELECT jl.project_id,
        COALESCE(SUM(CASE WHEN a.type = 'income' THEN jl.credit_minor - jl.debit_minor ELSE 0 END), 0) AS revenue_minor,
        COALESCE(SUM(CASE WHEN a.type = 'expense' THEN jl.debit_minor - jl.credit_minor ELSE 0 END), 0) AS cost_minor
      FROM journal_lines jl
      INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
      INNER JOIN accounts a ON a.id = jl.account_id
      WHERE jl.project_id IS NOT NULL AND a.type IN ('income', 'expense')
      GROUP BY jl.project_id
    )
    SELECT p.id, p.code, p.name, p.customer_id, c.name AS customer_name, p.status,
      p.start_date, p.target_end_date,
      COALESCE(actuals.revenue_minor, 0) AS revenue_minor,
      COALESCE(actuals.cost_minor, 0) AS cost_minor,
      COALESCE((
        SELECT COUNT(DISTINCT pc.customer_id)
        FROM project_customers pc
        WHERE pc.project_id = p.id AND (p.customer_id IS NULL OR pc.customer_id <> p.customer_id)
      ), 0) AS co_client_count,
      (
        SELECT GROUP_CONCAT(c2.name, ', ')
        FROM project_customers pc2
        INNER JOIN customers c2 ON c2.id = pc2.customer_id
        WHERE pc2.project_id = p.id AND (p.customer_id IS NULL OR pc2.customer_id <> p.customer_id)
      ) AS co_client_names,
      ${customerId ? `(
        SELECT pc3.role
        FROM project_customers pc3
        WHERE pc3.project_id = p.id AND pc3.customer_id = ?
        LIMIT 1
      )` : "NULL"} AS customer_role
    FROM projects p
    LEFT JOIN customers c ON c.id = p.customer_id
    LEFT JOIN actuals ON actuals.project_id = p.id
    ${customerId ? `
      WHERE (
        p.customer_id = ?
        OR EXISTS (SELECT 1 FROM project_customers pc WHERE pc.project_id = p.id AND pc.customer_id = ?)
      )
    ` : ""}
    ORDER BY CASE p.status WHEN 'active' THEN 0 WHEN 'draft' THEN 1 WHEN 'on_hold' THEN 2 WHEN 'completed' THEN 3 ELSE 4 END,
      p.code
  `).all(...values) as {
    id: string; code: string; name: string; customer_id: string | null; customer_name: string | null;
    status: ProjectStatus; start_date: string | null; target_end_date: string | null;
    revenue_minor: number; cost_minor: number;
    co_client_count: number; co_client_names: string | null; customer_role: ProjectCustomerRole | null;
  }[];
  return rows.map((row): ProjectListRow => ({
    id: row.id,
    code: row.code,
    name: row.name,
    customerId: row.customer_id,
    customerName: row.customer_name,
    coClientCount: Number(row.co_client_count || 0),
    coClientNames: row.co_client_names,
    customerRole: row.customer_role,
    status: row.status,
    startDate: row.start_date,
    targetEndDate: row.target_end_date,
    revenueMinor: row.revenue_minor,
    costMinor: row.cost_minor,
    profitMinor: row.revenue_minor - row.cost_minor,
  }));
}

/** Projects for a picker, without the cancelled ones. `usedIds`: those on the document that is opened, always shown. */
export const listProjectOptions = cache((businessId: string, userId: string, usedIds: readonly (string | null)[] = []) => {
  const { sqlite } = getBusinessDb(businessId, userId);
  const rows = sqlite.prepare(`
    SELECT p.id, p.code, p.name, p.customer_id, c.name AS customer_name, p.status,
      (
        SELECT GROUP_CONCAT(DISTINCT pc.customer_id)
        FROM project_customers pc
        WHERE pc.project_id = p.id
      ) AS associated_customer_ids
    FROM projects p LEFT JOIN customers c ON c.id = p.customer_id
    WHERE (p.is_active = 1 AND p.status <> 'cancelled') OR p.id IN (SELECT value FROM json_each(?))
    ORDER BY CASE p.status WHEN 'active' THEN 0 WHEN 'draft' THEN 1 WHEN 'on_hold' THEN 2 ELSE 3 END, p.code
  `).all(JSON.stringify(usedIds)) as {
    id: string;
    code: string;
    name: string;
    customer_id: string | null;
    customer_name: string | null;
    status: ProjectStatus;
    associated_customer_ids: string | null;
  }[];

  return rows.map((r) => {
    const set = new Set<string>();
    if (r.customer_id) set.add(r.customer_id);
    if (r.associated_customer_ids) {
      for (const cid of r.associated_customer_ids.split(",")) {
        if (cid.trim()) set.add(cid.trim());
      }
    }
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      customerId: r.customer_id,
      customerName: r.customer_name,
      customerIds: Array.from(set),
      status: r.status,
    };
  });
});

/**
 * The project's clients with what was invoiced to each under the project (less
 * credit notes), what they paid (less refunds) and what they still owe, in base currency, VAT
 * included: Invoiced − Collected = Outstanding on every row. Uses the same
 * invoice shares as the project overview, so the clients add up to its
 * Collected and Outstanding.
 */
export function listProjectCustomers(
  businessId: string,
  userId: string,
  projectId: string,
  salesFigures?: ProjectInvoiceFigures,
): ProjectCustomerSummary[] {
  const { sqlite } = getBusinessDb(businessId, userId);
  const figures = salesFigures ?? projectInvoiceFigures(sqlite, projectId, "sales");
  const rows = sqlite.prepare(`
    SELECT
      pc.id, pc.project_id, pc.customer_id, c.name AS customer_name, c.email AS customer_email, c.phone AS customer_phone,
      pc.role, pc.billing_percentage, pc.is_primary, pc.notes, pc.created_at
    FROM project_customers pc
    INNER JOIN customers c ON c.id = pc.customer_id
    WHERE pc.project_id = ?
    ORDER BY pc.is_primary DESC, pc.role, c.name
  `).all(projectId) as {
    id: string;
    project_id: string;
    customer_id: string;
    customer_name: string;
    customer_email: string | null;
    customer_phone: string | null;
    role: ProjectCustomerRole;
    billing_percentage: number | null;
    is_primary: number;
    notes: string | null;
    created_at: string;
  }[];

  return rows.map((r) => {
    const totals = projectInvoiceTotals(figures, r.customer_id);
    return {
      id: r.id,
      projectId: r.project_id,
      customerId: r.customer_id,
      customerName: r.customer_name,
      customerEmail: r.customer_email,
      customerPhone: r.customer_phone,
      // Before 2027 a project's former primary client kept the role, and the word as a note.
      role: r.role === "primary_client" && !r.is_primary ? "co_client" : r.role,
      billingPercentage: r.billing_percentage,
      isPrimary: Boolean(r.is_primary),
      notes: r.notes === "Primary Client" ? null : r.notes,
      invoicedMinor: totals.invoicedMinor,
      collectedMinor: totals.settledMinor,
      outstandingMinor: totals.openMinor,
      createdAt: r.created_at,
    };
  });
}

export function getProject(businessId: string, userId: string, projectId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const row = sqlite.prepare(`
    WITH actuals AS (
      SELECT jl.project_id,
        SUM(CASE WHEN a.type = 'income' THEN jl.credit_minor - jl.debit_minor ELSE 0 END) AS revenue_minor,
        SUM(CASE WHEN a.type = 'expense' THEN jl.debit_minor - jl.credit_minor ELSE 0 END) AS cost_minor
      FROM journal_lines jl
      INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
      INNER JOIN accounts a ON a.id = jl.account_id AND a.type IN ('income', 'expense')
      WHERE jl.project_id = ?
      GROUP BY jl.project_id
    )
    SELECT p.*, c.name AS customer_name,
      COALESCE(actuals.revenue_minor, 0) AS revenue_minor,
      COALESCE(actuals.cost_minor, 0) AS cost_minor
    FROM projects p
    LEFT JOIN customers c ON c.id = p.customer_id
    LEFT JOIN actuals ON actuals.project_id = p.id
    WHERE p.id = ?
  `).get(projectId, projectId) as Record<string, unknown> | undefined;
  if (!row) return null;
  const revenueMinor = Number(row.revenue_minor);
  const costMinor = Number(row.cost_minor);
  const customers = listProjectCustomers(businessId, userId, projectId);
  return {
    id: String(row.id), code: String(row.code), name: String(row.name),
    customerId: row.customer_id ? String(row.customer_id) : null,
    customerName: row.customer_name ? String(row.customer_name) : null,
    status: row.status as ProjectStatus,
    description: row.description ? String(row.description) : null,
    startDate: row.start_date ? String(row.start_date) : null,
    targetEndDate: row.target_end_date ? String(row.target_end_date) : null,
    actualEndDate: row.actual_end_date ? String(row.actual_end_date) : null,
    budgetRevenueMinor: row.budget_revenue_minor === null ? null : Number(row.budget_revenue_minor),
    budgetCostMinor: row.budget_cost_minor === null ? null : Number(row.budget_cost_minor),
    managerName: row.manager_name ? String(row.manager_name) : null,
    isActive: Boolean(row.is_active),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
    revenueMinor, costMinor, profitMinor: revenueMinor - costMinor,
    marginPercent: marginPercent(revenueMinor, costMinor),
    customers,
  };
}

function ensureCustomer(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], customerId: string) {
  if (!sqlite.prepare("SELECT 1 FROM customers WHERE id = ?").get(customerId)) throw new Error("Customer not found.");
}

function assertUniqueCode(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], code: string, excludeId?: string) {
  const row = sqlite.prepare(`SELECT id FROM projects WHERE code = ? COLLATE NOCASE${excludeId ? " AND id <> ?" : ""}`).get(...(excludeId ? [code, excludeId] : [code]));
  if (row) throw new Error("Project code already exists.");
}

function budgetValue(value: string) {
  return value ? parseMoneyToMinor(value, "Budget") : null;
}

export function createProject(businessId: string, userId: string, input: ProjectInput) {
  assertMutationPermission(businessId, userId, "projects", "create");
  const data = projectInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  if (data.customerId) ensureCustomer(sqlite, data.customerId);
  const id = randomUUID();
  const now = new Date().toISOString();
  let code = "";
  sqlite.transaction(() => {
    code = data.code || allocateNumber(sqlite, "project");
    assertUniqueCode(sqlite, code);
    sqlite.prepare(`
      INSERT INTO projects (
        id, code, name, customer_id, status, description, start_date, target_end_date,
        actual_end_date, budget_revenue_minor, budget_cost_minor, manager_name,
        is_active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, code, data.name, data.customerId || null, data.status, data.description || null,
      data.startDate || null, data.targetEndDate || null, data.actualEndDate || null,
      budgetValue(data.budgetRevenue), budgetValue(data.budgetCost), data.managerName || null,
      data.status === "cancelled" ? 0 : 1, now, now);

    if (data.customerId) {
      sqlite.prepare(`
        INSERT OR IGNORE INTO project_customers (
          id, project_id, customer_id, role, billing_percentage, is_primary, notes, created_at, updated_at
        ) VALUES (?, ?, ?, 'primary_client', NULL, 1, NULL, ?, ?)
      `).run(randomUUID(), id, data.customerId, now, now);
    }

    if (data.stakeholders && data.stakeholders.length > 0) {
      for (const sh of data.stakeholders) {
        if (!sh.customerId || sh.customerId === data.customerId) continue;
        ensureCustomer(sqlite, sh.customerId);
        sqlite.prepare(`
          INSERT OR REPLACE INTO project_customers (
            id, project_id, customer_id, role, billing_percentage, is_primary, notes, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)
        `).run(
          randomUUID(),
          id,
          sh.customerId,
          sh.role,
          sh.billingPercentage ? parseFloat(sh.billingPercentage) : null,
          sh.notes || null,
          now,
          now,
        );
      }
    }
  }).immediate();

  recordActivity(businessId, {
    userId,
    action: "created",
    entityType: "project",
    entityId: id,
    entityNumber: code,
    summary: `Created project "${data.name}" (${data.status})`,
    details: { name: data.name, code, status: data.status, customerId: data.customerId },
    sqlite,
  });

  return id;
}

export function updateProject(businessId: string, userId: string, projectId: string, input: ProjectInput) {
  assertMutationPermission(businessId, userId, "projects", "edit");
  const data = projectInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const current = sqlite.prepare("SELECT id, code, customer_id FROM projects WHERE id = ?").get(projectId) as { id: string; code: string; customer_id: string | null } | undefined;
  if (!current) throw new Error("Project not found.");
  if (data.customerId) ensureCustomer(sqlite, data.customerId);
  const code = data.code || current.code;
  assertUniqueCode(sqlite, code, projectId);

  const now = new Date().toISOString();
  sqlite.transaction(() => {
    assertUnchanged(sqlite, "projects", projectId, data.version, "project");
    sqlite.prepare(`
      UPDATE projects SET code = ?, name = ?, customer_id = ?, status = ?, description = ?,
        start_date = ?, target_end_date = ?, actual_end_date = ?, budget_revenue_minor = ?,
        budget_cost_minor = ?, manager_name = ?, is_active = ?, updated_at = ?
      WHERE id = ?
    `).run(code, data.name, data.customerId || null, data.status, data.description || null,
      data.startDate || null, data.targetEndDate || null, data.actualEndDate || null,
      budgetValue(data.budgetRevenue), budgetValue(data.budgetCost), data.managerName || null,
      data.status === "cancelled" ? 0 : 1, now, projectId);

    if ((data.customerId || null) !== current.customer_id) {
      stepDown(sqlite, projectId, now);
      if (data.customerId) {
        sqlite.prepare(`
          INSERT INTO project_customers (
            id, project_id, customer_id, role, billing_percentage, is_primary, notes, created_at, updated_at
          ) VALUES (?, ?, ?, 'primary_client', NULL, 1, NULL, ?, ?)
          ON CONFLICT(project_id, customer_id) DO UPDATE SET is_primary = 1, role = 'primary_client', updated_at = excluded.updated_at
        `).run(randomUUID(), projectId, data.customerId, now, now);
        // Whoever has documents on the project already stays on it.
        const others = sqlite.prepare(`
          SELECT DISTINCT customer_id FROM (${PROJECT_CUSTOMER_DOCUMENTS_SQL})
          WHERE customer_id NOT IN (SELECT customer_id FROM project_customers WHERE project_id = @projectId)
        `).pluck().all({ projectId }) as string[];
        for (const customerId of others) addCustomerToProjects(sqlite, businessId, userId, customerId, [projectId], { module: "projects", id: projectId });
      }
    }
  }).immediate();

  recordActivity(businessId, {
    userId,
    action: "updated",
    entityType: "project",
    entityId: projectId,
    entityNumber: code,
    summary: `Updated project "${data.name}" (${data.status})`,
    details: { name: data.name, code, status: data.status, customerId: data.customerId },
    sqlite,
  });
}

/** A project has one primary client: the one there was becomes a co-client. */
function stepDown(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], projectId: string, now: string) {
  sqlite.prepare(`UPDATE project_customers SET is_primary = 0, role = CASE WHEN role = 'primary_client' THEN 'co_client' ELSE role END, updated_at = ?
    WHERE project_id = ? AND (is_primary = 1 OR role = 'primary_client')`).run(now, projectId);
}

/** Finishes a project, or opens a finished or cancelled one again. */
export function setProjectCompleted(businessId: string, userId: string, projectId: string, completed: boolean) {
  assertMutationPermission(businessId, userId, "projects", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const project = sqlite.prepare("SELECT code, name, status FROM projects WHERE id = ?").get(projectId) as { code: string; name: string; status: ProjectStatus } | undefined;
    if (!project) throw new Error("Project not found.");
    const status = completed ? "completed" : "active";
    if (project.status === status) return;
    sqlite.prepare("UPDATE projects SET status = ?, is_active = 1, updated_at = ? WHERE id = ?").run(status, new Date().toISOString(), projectId);
    recordActivity(businessId, {
      userId, action: "updated", entityType: "project", entityId: projectId, entityNumber: project.code,
      summary: `${completed ? "Completed" : "Reopened"} project "${project.name}"`, details: { from: project.status, to: status }, sqlite,
    });
  }).immediate();
}

export function addProjectCustomer(
  businessId: string,
  userId: string,
  projectId: string,
  input: ProjectCustomerInput,
) {
  assertMutationPermission(businessId, userId, "projects", "edit");
  const data = projectCustomerInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const project = sqlite.prepare("SELECT id, code, customer_id FROM projects WHERE id = ?").get(projectId) as { id: string; code: string; customer_id: string | null } | undefined;
  if (!project) throw new Error("Project not found.");
  ensureCustomer(sqlite, data.customerId);

  const now = new Date().toISOString();
  sqlite.transaction(() => {
    const isPrimary = Boolean(data.isPrimary || data.role === "primary_client");
    if (isPrimary) {
      stepDown(sqlite, projectId, now);
      sqlite.prepare("UPDATE projects SET customer_id = ?, updated_at = ? WHERE id = ?").run(data.customerId, now, projectId);
    }

    sqlite.prepare(`
      INSERT INTO project_customers (
        id, project_id, customer_id, role, billing_percentage, is_primary, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id, customer_id) DO UPDATE SET
        role = excluded.role,
        billing_percentage = excluded.billing_percentage,
        is_primary = excluded.is_primary,
        notes = excluded.notes,
        updated_at = excluded.updated_at
    `).run(
      randomUUID(),
      projectId,
      data.customerId,
      data.role,
      data.billingPercentage ? parseFloat(data.billingPercentage) : null,
      isPrimary ? 1 : 0,
      data.notes || null,
      now,
      now,
    );
    recordClientChange(sqlite, businessId, userId, project, data.customerId, isPrimary ? "Made" : "Added");
  }).immediate();
}

export function removeProjectCustomer(businessId: string, userId: string, projectId: string, customerId: string) {
  assertMutationPermission(businessId, userId, "projects", "delete");
  const { sqlite } = getBusinessDb(businessId, userId);
  const project = sqlite.prepare("SELECT id, code, customer_id FROM projects WHERE id = ?").get(projectId) as { id: string; code: string; customer_id: string | null } | undefined;
  if (!project) throw new Error("Project not found.");

  if (project.customer_id === customerId) {
    const otherCustomers = sqlite.prepare("SELECT customer_id FROM project_customers WHERE project_id = ? AND customer_id <> ?").all(projectId, customerId) as { customer_id: string }[];
    if (otherCustomers.length > 0) {
      throw new Error("Cannot remove the primary client while other stakeholders remain. Please reassign the primary client first.");
    }
  }

  const linked = sqlite.prepare(`
    SELECT 1 FROM (${PROJECT_CUSTOMER_DOCUMENTS_SQL}) linked WHERE customer_id = @customerId LIMIT 1
  `).get({ projectId, customerId });

  if (linked) {
    throw new Error("Cannot remove customer because transactions have already been billed or quoted to them under this project.");
  }

  sqlite.transaction(() => {
    sqlite.prepare("DELETE FROM project_customers WHERE project_id = ? AND customer_id = ?").run(projectId, customerId);
    if (project.customer_id === customerId) {
      sqlite.prepare("UPDATE projects SET customer_id = NULL, updated_at = ? WHERE id = ?").run(new Date().toISOString(), projectId);
    }
    recordClientChange(sqlite, businessId, userId, project, customerId, "Removed");
  }).immediate();
}

export function projectToInput(project: NonNullable<ReturnType<typeof getProject>>): ProjectInput {
  return {
    code: project.code,
    name: project.name,
    customerId: project.customerId ?? "",
    status: project.status,
    description: project.description ?? "",
    startDate: project.startDate ?? "",
    targetEndDate: project.targetEndDate ?? "",
    actualEndDate: project.actualEndDate ?? "",
    budgetRevenue: project.budgetRevenueMinor === null ? "" : minorToInput(project.budgetRevenueMinor),
    budgetCost: project.budgetCostMinor === null ? "" : minorToInput(project.budgetCostMinor),
    managerName: project.managerName ?? "",
    stakeholders: (project.customers || []).map((c) => ({
      customerId: c.customerId,
      role: c.role,
      billingPercentage: c.billingPercentage !== null ? String(c.billingPercentage) : "",
      isPrimary: c.isPrimary,
      notes: c.notes ?? "",
    })),
  };
}

/** How many documents of each kind are on a project, drafts and void ones too: "2 sales invoices and 1 journal entry", or null. */
function documentsOnProject(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], projectId: string) {
  const found = PROJECT_DOCUMENTS.flatMap(({ table, lines, parent, noun: [one, many] }) => {
    const parts = [table && `SELECT id FROM ${table} WHERE project_id = @projectId`, lines && `SELECT ${parent} FROM ${lines} WHERE project_id = @projectId`].filter(Boolean);
    const count = sqlite.prepare(`SELECT COUNT(*) FROM (${parts.join(" UNION ")})`).pluck().get({ projectId }) as number;
    return count ? [`${count} ${count === 1 ? one : many}`] : [];
  });
  if (found.length) return andList(found);
  return PROJECT_POSTINGS.some((table) => sqlite.prepare(`SELECT 1 FROM ${table} WHERE project_id = ? LIMIT 1`).get(projectId)) ? "entries in the ledger" : null;
}

/** Deletes a project no document is on, with its notes and files. */
export function deleteProject(businessId: string, userId: string, projectId: string) {
  assertMutationPermission(businessId, userId, "projects", "delete");
  const { sqlite, paths } = getBusinessDb(businessId, userId);
  const files = sqlite.transaction(() => {
    const existing = sqlite.prepare("SELECT code, name FROM projects WHERE id = ?").get(projectId) as { code: string; name: string } | undefined;
    if (!existing) throw new Error("Project not found.");
    const documents = documentsOnProject(sqlite, projectId);
    if (documents) throw new Error(`${existing.code} ${existing.name} is on ${documents}, so it can't be deleted. Mark it as completed instead.`);
    const stored = sqlite.prepare("SELECT storage_path FROM project_attachments WHERE project_id = ?").pluck().all(projectId) as string[];
    for (const table of PROJECT_LABEL_TABLES) sqlite.prepare(`UPDATE ${table} SET project_id = NULL WHERE project_id = ?`).run(projectId);
    for (const table of PROJECT_OWN_TABLES) sqlite.prepare(`DELETE FROM ${table} WHERE project_id = ?`).run(projectId);
    sqlite.prepare("DELETE FROM projects WHERE id = ?").run(projectId);
    recordActivity(businessId, {
      userId,
      action: "deleted",
      entityType: "project",
      entityId: projectId,
      entityNumber: existing.code,
      summary: `Deleted project "${existing.name}" (${existing.code})`,
      sqlite,
    });
    return stored;
  }).immediate();
  removeStoredFiles(paths.attachments, files);
}

import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

export type RevisionEngineConfig = {
  headerTable: string;
  lineTable: string;
  headerIdColumn: string;
  lineHeaderIdColumn: string;
  documentNumberColumn: string;
  statusColumn?: string;
};

const ALLOWED_HEADER_TABLES = new Set([
  "sales_quotes",
  "purchase_quotes",
  "sales_orders",
  "purchase_orders",
]);

const ALLOWED_LINE_TABLES = new Set([
  "sales_quote_lines",
  "purchase_quote_lines",
  "sales_order_lines",
  "purchase_order_lines",
]);

const ALLOWED_ID_COLUMNS = new Set([
  "id",
  "quote_id",
  "order_id",
  "sales_quote_id",
  "purchase_quote_id",
  "sales_order_id",
  "purchase_order_id",
]);

const ALLOWED_DOC_NUM_COLUMNS = new Set(["quote_number", "order_number"]);
const ALLOWED_STATUS_COLUMNS = new Set(["status", "document_status"]);

function validateRevisionConfig(config: RevisionEngineConfig): void {
  if (!ALLOWED_HEADER_TABLES.has(config.headerTable)) {
    throw new Error(`Unauthorized revision header table: ${config.headerTable}`);
  }
  if (!ALLOWED_LINE_TABLES.has(config.lineTable)) {
    throw new Error(`Unauthorized revision line table: ${config.lineTable}`);
  }
  if (!ALLOWED_ID_COLUMNS.has(config.headerIdColumn)) {
    throw new Error(`Unauthorized revision header ID column: ${config.headerIdColumn}`);
  }
  if (!ALLOWED_ID_COLUMNS.has(config.lineHeaderIdColumn)) {
    throw new Error(`Unauthorized revision line header ID column: ${config.lineHeaderIdColumn}`);
  }
  if (!ALLOWED_DOC_NUM_COLUMNS.has(config.documentNumberColumn)) {
    throw new Error(`Unauthorized document number column: ${config.documentNumberColumn}`);
  }
  if (config.statusColumn && !ALLOWED_STATUS_COLUMNS.has(config.statusColumn)) {
    throw new Error(`Unauthorized status column: ${config.statusColumn}`);
  }
}

function sanitizeColumnList(columns: string[]): string[] {
  return columns.filter((col) => /^[a-zA-Z0-9_]+$/.test(col));
}

/** Copies a document into a new draft revision beside it. The document itself is not touched. */
export function createDocumentRevision(
  sqlite: Database.Database,
  config: RevisionEngineConfig,
  userId: string,
  sourceDocumentId: string
): string {
  validateRevisionConfig(config);
  const source = sqlite
    .prepare(`SELECT * FROM ${config.headerTable} WHERE ${config.headerIdColumn} = ?`)
    .get(sourceDocumentId) as any;

  if (!source) {
    throw new Error("Document not found.");
  }

  const rootId = source.root_quote_id || source.root_order_id || source[config.headerIdColumn];
  const originalBaseNumber = source.base_quote_number || source.base_order_number;
  // The family's base is the original's number (stripping "-R…" would break a prefix such as "SO-R").
  const root = sqlite
    .prepare(`SELECT ${config.documentNumberColumn} AS number, revision_number FROM ${config.headerTable} WHERE ${config.headerIdColumn} = ?`)
    .get(rootId) as { number: string; revision_number: number | null } | undefined;
  const baseNumber =
    originalBaseNumber ||
    (root && !Number(root.revision_number) ? root.number : source[config.documentNumberColumn].replace(/-R\d+$/, ""));

  // Find all revisions in this family to determine next revision number.
  const rootCol = config.headerTable.includes("quote") ? "root_quote_id" : "root_order_id";
  const statusCol = config.statusColumn || "document_status";
  const familyRevisions = sqlite
    .prepare(
      `SELECT ${config.headerIdColumn}, ${config.documentNumberColumn} AS number, revision_number, ${statusCol} AS status
       FROM ${config.headerTable}
       WHERE ${rootCol} = ? OR ${config.headerIdColumn} = ?`
    )
    .all(rootId, rootId) as any[];

  // One draft revision at a time.
  const draftRevision = familyRevisions.find((r) => r.status === "draft" || r.status === "pending_approval");
  if (draftRevision) {
    throw new Error(`${draftRevision.number} is already a draft of this document. Open it instead.`);
  }

  const maxRevision = familyRevisions.reduce((max, r) => Math.max(max, r.revision_number ?? 0), 0);
  const nextRevision = maxRevision + 1;
  const newDocumentNumber = `${baseNumber}-R${nextRevision}`;
  const newDocumentId = randomUUID();
  const now = new Date().toISOString();

  sqlite.transaction(() => {
    // 1. Insert new revision header
    // We get all columns from the source document, update the relevant ones, and insert.
    const columns = sanitizeColumnList(Object.keys(source));
    
    const newDoc = { ...source };
    newDoc[config.headerIdColumn] = newDocumentId;
    newDoc[config.documentNumberColumn] = newDocumentNumber;
    newDoc[rootCol] = rootId;
    newDoc[config.headerTable.includes("quote") ? "base_quote_number" : "base_order_number"] = baseNumber;
    newDoc.revision_number = nextRevision;
    // A draft beside the document: the source stays in force until this one is issued (`replaceRevisionInForce`).
    newDoc.is_latest_revision = 0;
    newDoc[config.statusColumn || "document_status"] = "draft";
    // A revision is numbered from its family (e.g. SQ-0004-R2): no draft reference.
    newDoc.draft_number = null;
    newDoc.superseded_from_status = null;
    newDoc.previous_revision_id = sourceDocumentId;
    
    // reset dates and creator
    newDoc.created_by = userId;
    newDoc.created_at = now;
    newDoc.updated_at = now;

    // Build dynamic insert
    const insertCols = columns.join(", ");
    const insertPlaceholders = columns.map(() => "?").join(", ");
    const insertValues = columns.map((col) => newDoc[col]);

    sqlite
      .prepare(`INSERT INTO ${config.headerTable} (${insertCols}) VALUES (${insertPlaceholders})`)
      .run(...insertValues);

    // 2. Duplicate lines and any line-level custom field values
    const lines = sqlite
      .prepare(`SELECT * FROM ${config.lineTable} WHERE ${config.lineHeaderIdColumn} = ?`)
      .all(sourceDocumentId) as any[];

    const copyCustomFieldValues = (oldEntityId: string, newEntityId: string) => {
      const cfRows = sqlite
        .prepare(`SELECT * FROM custom_field_values WHERE entity_id = ?`)
        .all(oldEntityId) as any[];
      if (cfRows.length === 0) return;

      const cfCols = sanitizeColumnList(Object.keys(cfRows[0]));
      const cfInsertCols = cfCols.join(", ");
      const cfInsertPlaceholders = cfCols.map(() => "?").join(", ");
      const insertCfStmt = sqlite.prepare(
        `INSERT INTO custom_field_values (${cfInsertCols}) VALUES (${cfInsertPlaceholders})`
      );

      for (const cf of cfRows) {
        const newCf = { ...cf };
        newCf.id = randomUUID();
        newCf.entity_id = newEntityId;
        if ("updated_at" in newCf) newCf.updated_at = now;
        const cfValues = cfCols.map((col) => newCf[col]);
        insertCfStmt.run(...cfValues);
      }
    };

    if (lines.length > 0) {
      const lineColumns = sanitizeColumnList(Object.keys(lines[0]));
      const lineInsertCols = lineColumns.join(", ");
      const lineInsertPlaceholders = lineColumns.map(() => "?").join(", ");
      const insertLineStmt = sqlite.prepare(
        `INSERT INTO ${config.lineTable} (${lineInsertCols}) VALUES (${lineInsertPlaceholders})`
      );

      for (const line of lines) {
        const oldLineId = String(line.id);
        const newLineId = randomUUID();
        const newLine = { ...line };
        newLine.id = newLineId;
        newLine[config.lineHeaderIdColumn] = newDocumentId;
        const lineValues = lineColumns.map((col) => newLine[col]);
        insertLineStmt.run(...lineValues);
        copyCustomFieldValues(oldLineId, newLineId);
      }
    }

    // 3. Duplicate header custom fields
    copyCustomFieldValues(sourceDocumentId, newDocumentId);
  }).immediate();

  return newDocumentId;
}

/**
 * Deletes a plain draft, or a draft revision from when New revision replaced
 * the document at once (before 2026-12-29): the revision it replaced is current again,
 * with the status it had before. `beforeDelete` runs first, inside the
 * transaction, with the id of the revision that will be restored (null for a
 * plain draft): documents pointing at the draft are moved or released there.
 * Returns the restored revision's id, or null.
 */
export function deleteDraftRevision(
  sqlite: Database.Database,
  config: RevisionEngineConfig,
  documentId: string,
  beforeDelete?: (restoredId: string | null) => void,
): string | null {
  validateRevisionConfig(config);
  const doc = sqlite
    .prepare(`SELECT * FROM ${config.headerTable} WHERE ${config.headerIdColumn} = ?`)
    .get(documentId) as any;

  if (!doc) throw new Error("Document not found.");
  if (doc[config.statusColumn || "document_status"] !== "draft") {
    throw new Error("Only draft revisions can be deleted.");
  }
  
  const rootCol = config.headerTable.includes("quote") ? "root_quote_id" : "root_order_id";
  const rootId = doc[rootCol] || doc[config.headerIdColumn];

  return sqlite.transaction(() => {
    // The revision this draft replaced (or, for older data, the highest
    // remaining one), restored with the status it had before.
    const replaced = doc.previous_revision_id
      ? (sqlite.prepare(`SELECT * FROM ${config.headerTable} WHERE ${config.headerIdColumn} = ?`).get(doc.previous_revision_id) as any)
      : undefined;
    const previous = replaced ?? (sqlite
      .prepare(
        `SELECT * FROM ${config.headerTable} WHERE (${rootCol} = ? OR ${config.headerIdColumn} = ?) AND ${config.headerIdColumn} <> ? ORDER BY revision_number DESC LIMIT 1`
      )
      .get(rootId, rootId, documentId) as any);
    const restoredId: string | null = previous ? previous[config.headerIdColumn] : null;

    beforeDelete?.(restoredId);
    sqlite.prepare(`DELETE FROM ${config.headerTable} WHERE ${config.headerIdColumn} = ?`).run(documentId);

    if (restoredId) {
      const statusCol = config.statusColumn || "document_status";
      const fallbackStatus = config.headerTable.includes("order") ? (config.headerTable === "purchase_orders" ? "issued" : "active") : "sent";
      const now = new Date().toISOString();
      sqlite
        .prepare(`
          UPDATE ${config.headerTable}
          SET is_latest_revision = 1,
              ${statusCol} = CASE
                WHEN ${statusCol} = 'superseded' THEN COALESCE(superseded_from_status, ?)
                ELSE ${statusCol}
              END,
              superseded_from_status = NULL,
              updated_at = ?
          WHERE ${config.headerIdColumn} = ?
        `)
        .run(fallbackStatus, now, restoredId);
    }
    return restoredId;
  }).immediate();
}

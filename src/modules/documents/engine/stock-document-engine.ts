import { assertHasLines } from "@/modules/documents/document-lines";
import { chosenVoidDay, onDayText, type VoidDay } from "@/modules/accounting/services/void-day-service";
import { keepVersion } from "@/modules/history/history-service";
import type { EditLock } from "@/modules/documents/engine/invoice-edit-lock";
import { assertUnchanged } from "@/modules/shared/record-version";
import { assertDocumentCapacity } from "@/core/permissions/document-caps";
import { assignLineUnitsSql, type LineTable } from "@/modules/units-of-measure/line-units";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { z } from "zod";
import { getBusinessDb } from "@/core/db/business";
import { assertMutationPermission, assertPostDraftPermission, assertSavePermission, assertDeleteDraftPermission } from "@/core/permissions/mutation-permissions";
import { parseQuantityToMicros } from "@/modules/accounting/calculations/money";
import { allocateNumber, type NumberKind } from "@/modules/accounting/services/numbering-service";
import { assertDateNotLocked, closedPeriodText } from "@/modules/accounting/services/financial-lock-service";
import {
  assertInventoryPostingOrder,
  assertInventorySourceIsLatest,
  stockHeldText,
} from "@/modules/inventory/inventory-chronology";
import type { InventoryDocumentIntent, InventoryDocumentStatus } from "@/modules/inventory/inventory-document";
import { blankLocationId } from "@/modules/inventory/inventory-location-service";
import { itemsThatMove } from "@/modules/inventory/stock-items";
import { settleStock } from "@/modules/inventory/stock-settling";
import { deleteSourceMovements, insertInventoryMovement } from "@/modules/inventory/inventory-valuation";
import { detachDocumentAttachmentsInTransaction, removeStoredFiles } from "@/modules/attachments/document-attachment-service";
import { markDocumentImagesUsed } from "@/modules/document-images/document-image-service";
import { insertLineRows, insertRow, updateRow, type ColumnValues } from "./document-sql";
import { saveDocumentExtrasInTransaction } from "@/modules/documents/document-extras";
import type { DocumentExtras } from "@/modules/documents/document-extras-input";
import { saveLineCustomFieldValuesInTransaction } from "@/modules/custom-fields/custom-field-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { addCustomerToProjects } from "@/modules/projects/project-clients";
import { effectiveProjectId } from "@/modules/projects/project-validation";
import { logOnInvoice } from "./invoice-deliveries";
import type { KnownDocuments } from "@/modules/documents/made-meanwhile";
import { assertEditDeliversOnce, goodsOn } from "./job-documents";
import { PURCHASE_FULFILMENT, SALES_FULFILMENT } from "./order-fulfilment";

/**
 * Config-driven engine for stock documents that move inventory at one
 * location: delivery notes (stock out) and goods receipts (stock in).
 *
 * The engine owns the shared lifecycle — draft create/update, posting with
 * period-lock and stock-chronology checks, re-posting an edited posted
 * document, void with reversing movements, and draft deletion. Document
 * specifics (header columns, source-document validation, valuation, the
 * stock-movement / journal posting itself) are hooks on {@link StockDocumentConfig}.
 *
 * Lines may name an item or be free text. Only lines with goods move stock
 * (a service never does), and only while the document updates stock; then a blank location means the
 * default one (forms show none while the business has a single location).
 * A document that moves none is a proof of delivery: it is in no ledger, so a
 * closed period doesn't hold it. While the stock of a posted document stays as
 * it is (`postedStockOf`), its links, reference and wording can always be
 * saved, also in a closed period or when the item moved again since.
 *
 * Every exported command asserts its own permission on the document's scope
 * (module-access.ts): create/edit (plus post) on save, delete to void or
 * delete. Posting that moves stock also needs Inventory's `post`.
 */

type Sqlite = Database.Database;

export type StockDocumentHeader = {
  id: string;
  number: string;
  date: string;
  locationId: string;
  projectId: string | null;
  createdAt: string;
};

type StockInputLine = { itemId: string; description: string; descriptionRich?: unknown; quantity: string; projectId: string; customFields?: Record<string, string> };
type StockInput = { version?: string; known?: KnownDocuments; date: string; locationId: string; updatesStock: boolean; projectId: string; lines: StockInputLine[] } & DocumentExtras;
export type StockLineBase = { id: string; itemId: string | null; quantityMicros: number; lineIndex: number };

export type StockDocumentConfig<Data extends StockInput, Line extends StockLineBase, State = void> = {
  sourceType: "delivery_note" | "goods_receipt";
  /** Title-case name used in messages, e.g. "Delivery Note". */
  label: string;
  pluralLabel: string;
  /** Sentence-case name used for period-lock messages, e.g. "Delivery note". */
  lockLabel: string;
  schema: z.ZodType<Data, unknown>;
  table: "delivery_notes" | "goods_receipts";
  numberColumn: string;
  numbering: NumberKind;
  scope: "delivery-notes" | "goods-receipts";
  lines: { table: string; parentColumn: string; columns: Record<string, (line: Line) => unknown> };
  /** "out" issues stock (delivery), "in" receives it (goods receipt). */
  direction: "out" | "in";
  movementType: "delivery" | "goods_receipt";
  /** Raised on void when a line's original movement is missing. */
  missingMovementMessage: string;
  /** Document-specific header columns written on insert and update. */
  headerColumns: (data: Data) => ColumnValues;
  validateHeader: (sqlite: Sqlite, data: Data, documentId?: string) => void;
  /** Builds a stored line from an input line (an item is already known to be active). */
  prepareLine: (line: Data["lines"][number], base: StockLineBase & { description: string; descriptionRich?: unknown; projectId: string | null }, sqlite: Sqlite, data: Data) => Line;
  validateSources: (sqlite: Sqlite, data: Data, lines: Line[], documentId?: string) => void;
  /** Re-values lines before posting (goods receipts costed from a purchase invoice). */
  valueLines?: (sqlite: Sqlite, lines: Line[], data: Data, documentId?: string) => Line[];
  /** The items that move stock although they are not tracked. */
  dueInStock?: (sqlite: Sqlite, data: Data) => readonly string[];
  /** The lines with goods that move no stock all the same (their ids). */
  staysOut?: (sqlite: Sqlite, lines: readonly StockLine<Line>[], data: Data, documentId?: string) => ReadonlySet<string>;
  /** Reads what a re-post needs to know about the posted version. */
  loadPostedState?: (sqlite: Sqlite, documentId: string) => State;
  /** Runs after a posted document's movements are removed, before it is re-posted. */
  afterMovementsRemoved?: (sqlite: Sqlite, state: State, lines: StockLine<Line>[], data: Data) => void;
  /** The value a line would put in stock, when that comes from the line itself (a receipt); a delivery takes the average cost. */
  stockValue?: (line: Line) => number;
  /** Posts the journal again from the movements, which stayed: only a project changed. */
  projectsChanged?: (sqlite: Sqlite, header: StockDocumentHeader) => void;
  /** Writes stock movements (and any journal) for a posting; `lines` are those that move stock (none: undo what a re-post had). */
  post: (sqlite: Sqlite, header: StockDocumentHeader, lines: readonly StockLine<Line>[], replace: boolean) => void;
  /** Extra check per line before its reversing movement is written. */
  beforeVoidLine?: (sqlite: Sqlite, line: VoidLine, locationId: string) => void;
  /** Runs after the reversing movements (e.g. reverse the journal). */
  /** `day`: when it leaves the books, the same as its stock. */
  afterVoidMovements?: (sqlite: Sqlite, header: VoidHeader & { id: string }, day: VoidDay) => void;
  /** Runs last when a document was posted, posted again or taken back, also one on paper only; `invoiceIds`: the invoices it is and was on. */
  afterStockChanged?: (sqlite: Sqlite, invoiceIds: readonly string[]) => void;
  /** Runs after that whenever stock moved (the first time too), or went to another invoice or order; `links`: those it is and was on. */
  afterGoodsMoved?: (sqlite: Sqlite, actor: { businessId: string; userId: string }, links: { invoiceIds: readonly (string | null)[]; orderIds: readonly (string | null)[] }) => void;
};

/** A line that moves stock: it has an item. */
export type StockLine<Line extends StockLineBase> = Line & { itemId: string };

type VoidLine = {
  id: string;
  item_id: string;
  quantity_micros: number;
  project_id: string | null;
  unit_cost_micros: number;
  value_delta_minor: number;
};
type VoidHeader = {
  number: string;
  date: string;
  location_id: string | null;
  updates_stock: number;
  project_id: string | null;
  document_status: InventoryDocumentStatus;
};

type PostedStockLine = { movementId: string; lineId: string; itemId: string; quantityMicros: number; valueMinor: number; projectId: string | null };

/**
 * What a posted document moved, when `lines` move the same (date, location,
 * items, quantities, cost): each line then takes the id of the posted one, so
 * its movement stays. Null when the stock has to be posted again.
 */
function postedStockOf<Data extends StockInput, Line extends StockLineBase, State>(
  config: StockDocumentConfig<Data, Line, State>,
  sqlite: Sqlite,
  documentId: string,
  data: Data,
  lines: readonly StockLine<Line>[],
): { line: StockLine<Line>; posted: PostedStockLine }[] | null {
  const movements = sqlite.prepare(`SELECT id AS movementId, source_line_id AS lineId, item_id AS itemId, ABS(quantity_delta_micros) AS quantityMicros,
      ABS(value_delta_minor) AS valueMinor, project_id AS projectId, date, location_id AS locationId
    FROM inventory_movements WHERE source_type = ? AND source_id = ? ORDER BY rowid`).all(config.sourceType, documentId) as (PostedStockLine & { date: string; locationId: string })[];
  if (!movements.length || movements.length !== lines.length) return null;
  if (movements.some((movement) => movement.date !== data.date || movement.locationId !== data.locationId || !movement.lineId)) return null;
  const left = [...movements];
  const pairs: { line: StockLine<Line>; posted: PostedStockLine }[] = [];
  for (const line of lines) {
    const at = left.findIndex((movement) => movement.itemId === line.itemId && movement.quantityMicros === line.quantityMicros && (!config.stockValue || config.stockValue(line) === movement.valueMinor));
    if (at < 0) return null;
    pairs.push({ line, posted: left.splice(at, 1)[0] });
  }
  for (const { line, posted } of pairs) line.id = posted.lineId;
  return pairs;
}

function prepareStockLines<Data extends StockInput, Line extends StockLineBase, State>(
  config: StockDocumentConfig<Data, Line, State>,
  sqlite: Sqlite,
  data: Data,
  documentId?: string,
) {
  const items = new Map(
    (sqlite.prepare("SELECT id, name, is_active FROM inventory_items").all() as { id: string; name: string; is_active: number }[]).map((item) => [item.id, item]),
  );
  // A line that is on the posted document already keeps its item, although that was made inactive since.
  const posted = documentId
    ? sqlite.prepare(`SELECT l.item_id AS itemId, l.quantity_micros AS quantityMicros FROM ${config.lines.table} l INNER JOIN ${config.table} d ON d.id = l.${config.lines.parentColumn}
        WHERE d.id = ? AND d.document_status = 'posted' AND l.item_id IS NOT NULL`).all(documentId) as { itemId: string; quantityMicros: number }[]
    : [];
  return data.lines.map((line, position): Line => {
    const item = items.get(line.itemId);
    if (line.itemId && !item) throw new Error("Choose an active inventory item.");
    const kept = posted.findIndex((old) => old.itemId === line.itemId && old.quantityMicros === parseQuantityToMicros(line.quantity));
    if (kept >= 0) posted.splice(kept, 1);
    else if (item && !item.is_active) throw new Error(`Line ${position + 1}: item ${item.name} is inactive. Choose another, or activate it first.`);
    return config.prepareLine(line, {
      id: randomUUID(),
      itemId: line.itemId || null,
      description: line.description,
      descriptionRich: line.descriptionRich,
      quantityMicros: parseQuantityToMicros(line.quantity),
      projectId: line.projectId || null,
      lineIndex: position,
    }, sqlite, data);
  });
}

/**
 * Creates or updates a stock document; `post` (or editing a posted document)
 * writes its stock movements. Requires create/edit (plus post) on its scope.
 */
export function saveStockDocument<Data extends StockInput, Line extends StockLineBase, State>(
  config: StockDocumentConfig<Data, Line, State>,
  businessId: string,
  userId: string,
  input: unknown,
  intent: InventoryDocumentIntent,
  documentId?: string,
  /** A draft posted from its page as it was saved: that takes the right to post and no more. */
  asSaved = false,
) {
  if (asSaved) assertPostDraftPermission(businessId, userId, config.scope, false);
  else assertSavePermission(businessId, userId, config.scope, documentId, intent);
  const data = config.schema.parse(input);
  if (intent === "post") assertHasLines(data.lines);
  const { sqlite } = getBusinessDb(businessId, userId);
  const now = new Date().toISOString();
  const id = documentId ?? randomUUID();

  sqlite.transaction(() => {
    const fulfilment = config.table === "delivery_notes" ? SALES_FULFILMENT : PURCHASE_FULFILMENT;
    const goodsBefore = documentId && data.known ? goodsOn(sqlite, fulfilment, [documentId]) : null;
    config.validateHeader(sqlite, data, documentId);
    const enteredLines = prepareStockLines(config, sqlite, data, documentId);
    config.validateSources(sqlite, data, enteredLines, documentId);
    const lines = config.valueLines ? config.valueLines(sqlite, enteredLines, data, documentId) : enteredLines;
    const moving = data.updatesStock ? itemsThatMove(sqlite, lines.map((line) => line.itemId), { type: config.sourceType, id }, config.dueInStock?.(sqlite, data)) : null;
    const goodsLines = lines.filter((line): line is StockLine<Line> => Boolean(line.itemId && moving?.has(line.itemId)));
    const out = goodsLines.length ? config.staysOut?.(sqlite, goodsLines, data, documentId) : undefined;
    const stockLines = out?.size ? goodsLines.filter((line) => !out.has(line.id)) : goodsLines;
    if (stockLines.length && !data.locationId) (data as StockInput).locationId = blankLocationId(sqlite, documentId ? { table: config.table, id: documentId } : undefined);
    if (stockLines.length || data.locationId) assertUsableLocation(sqlite, data.locationId, documentId ? { table: config.table, id: documentId } : undefined);

    let number: string;
    let wasPosted = false;
    let shouldPost = intent === "post";
    let postedState: State | undefined;
    let movedStock = false;
    let kept: ReturnType<typeof postedStockOf<Data, Line, State>> = null;
    if (documentId) {
      const current = sqlite.prepare(`SELECT ${config.numberColumn} AS number, document_status, date FROM ${config.table} WHERE id = ?`).get(documentId) as
        | { number: string; document_status: InventoryDocumentStatus; date: string }
        | undefined;
      if (!current) throw new Error(`${config.label} not found.`);
      if (current.document_status === "void") throw new Error(`A cancelled ${config.label} cannot be edited.`);
      assertUnchanged(sqlite, config.table, documentId, data.version, config.label.toLowerCase());
      keepVersion(sqlite, { type: config.sourceType, id: documentId, action: "edited", userId });
      number = current.number;
      wasPosted = current.document_status === "posted";
      shouldPost = wasPosted || intent === "post";
      if (wasPosted) assertHasLines(data.lines);
      if (wasPosted) {
        movedStock = hasMovedStock(sqlite, config.sourceType, documentId);
        kept = movedStock ? postedStockOf(config, sqlite, documentId, data, stockLines) : null;
        if (!kept) {
          if (movedStock) assertDateNotLocked(sqlite, current.date, config.lockLabel);
          assertInventorySourceIsLatest(sqlite, config.sourceType, documentId, "edit");
          postedState = config.loadPostedState?.(sqlite, documentId);
        }
      }
    } else {
      number = allocateNumber(sqlite, config.numbering);
    }

    if (shouldPost) {
      assertMutationPermission(businessId, userId, config.scope, "post");
    }
    if (shouldPost && !kept) {
      // Taking back what it moved needs the inventory right as much as moving it.
      if (stockLines.length || movedStock) assertMutationPermission(businessId, userId, "inventory", "post");
      if (stockLines.length) assertDateNotLocked(sqlite, data.date, config.lockLabel);
      assertInventoryPostingOrder(
        sqlite,
        data.date,
        stockLines.map((line) => ({ itemId: line.itemId, locationId: data.locationId })),
        { sourceType: config.sourceType, sourceId: id },
      );
    }
    if (wasPosted && !kept) {
      deleteSourceMovements(sqlite, config.sourceType, id);
      config.afterMovementsRemoved?.(sqlite, postedState as State, stockLines, data);
    }

    const header = config.headerColumns(data);
    const side = config.table === "delivery_notes" ? SALES_FULFILMENT : PURCHASE_FULFILMENT;
    const invoiceId = header[side.documentInvoice] as string | null;
    const orderId = header[side.documentOrder] as string | null;
    const { invoiceId: previousInvoiceId, orderId: previousOrderId } = documentId ? linksOf(sqlite, config, documentId) : { invoiceId: null, orderId: null };
    if (header.customer_id) addCustomerToProjects(sqlite, businessId, userId, header.customer_id as string, [data.projectId, ...data.lines.map((line) => line.projectId)], { module: config.scope, id: documentId });
    markDocumentImagesUsed(sqlite, header.content_sections as string | null);
    const itemsBefore = sqlite.prepare(`SELECT DISTINCT item_id FROM ${config.lines.table} WHERE ${config.lines.parentColumn} = ? AND item_id IS NOT NULL`).pluck().all(id) as string[];
    const oldLineIds = (sqlite.prepare(`SELECT id FROM ${config.lines.table} WHERE ${config.lines.parentColumn} = ?`).all(id) as { id: string }[]).map((row) => row.id);
    if (documentId) {
      updateRow(sqlite, config.table, documentId, { ...header, updated_at: now });
      sqlite.prepare(`DELETE FROM ${config.lines.table} WHERE ${config.lines.parentColumn} = ?`).run(documentId);
    } else {
      assertDocumentCapacity(businessId, sqlite, config.table);
      insertRow(sqlite, config.table, {
        id,
        [config.numberColumn]: number,
        ...header,
        document_status: "draft",
        created_by: userId,
        created_at: now,
        updated_at: now,
        posted_at: null,
        voided_at: null,
      });
    }

    insertLineRows(sqlite, config.lines.table, lines, {
      id: (line) => line.id,
      [config.lines.parentColumn]: () => id,
      ...config.lines.columns,
    });
    assignLineUnitsSql(sqlite as never, config.lines.table as LineTable, id);
    saveLineCustomFieldValuesInTransaction(sqlite, `${config.sourceType}_line`, lines.map((line, index) => ({ lineId: line.id, customFields: data.lines[index].customFields })), oldLineIds);
    saveDocumentExtrasInTransaction(sqlite, { documentType: config.sourceType.replace(/_/g, "-"), documentId: id, customFieldEntity: config.sourceType }, data);
    if (shouldPost) {
      const posting = { id, number, date: data.date, locationId: data.locationId, projectId: data.projectId || null, createdAt: now };
      if (!kept) config.post(sqlite, posting, stockLines, wasPosted);
      else moveToProjects(config, sqlite, posting, kept);
      sqlite.prepare(`UPDATE ${config.table} SET document_status = 'posted', posted_at = COALESCE(posted_at, ?) WHERE id = ?`).run(now, id);
      if (!kept) config.afterStockChanged?.(sqlite, [...new Set([previousInvoiceId, invoiceId])].filter((value): value is string => Boolean(value)));
      if (kept ? previousInvoiceId !== invoiceId || previousOrderId !== orderId : stockLines.length || movedStock) {
        config.afterGoodsMoved?.(sqlite, { businessId, userId }, { invoiceIds: [previousInvoiceId, invoiceId], orderIds: [previousOrderId, orderId] });
      }
      settleStock(sqlite, { businessId, userId }, { itemIds: [...itemsBefore, ...lines.map((line) => line.itemId)], ...(side === PURCHASE_FULFILMENT ? { received: true, billIds: [previousInvoiceId, invoiceId], orderIds: [previousOrderId, orderId] } : {}) });
    }
    const action = shouldPost && !wasPosted ? "posted" : documentId ? "updated" : "created";
    logStockDocument(config, businessId, userId, sqlite, id, number, action, action === "posted" ? "Posted" : wasPosted ? "Updated posted" : documentId ? "Updated draft" : "Created draft");
    if (previousInvoiceId !== invoiceId) {
      if (previousInvoiceId) logOnInvoice(businessId, userId, side, previousInvoiceId, "removed", [number]);
      if (invoiceId) logOnInvoice(businessId, userId, side, invoiceId, "added", [number]);
    }
    if (goodsBefore) assertEditDeliversOnce(sqlite, fulfilment, id, data.known, goodsBefore);
  }).immediate();

  return id;
}

/** The stock stays, but its movements (and the cost of sales) go to other projects. */
function moveToProjects<Data extends StockInput, Line extends StockLineBase, State>(
  config: StockDocumentConfig<Data, Line, State>, sqlite: Sqlite, header: StockDocumentHeader, kept: { line: StockLine<Line>; posted: PostedStockLine }[],
) {
  const moved = kept.flatMap(({ line, posted }) => {
    const projectId = effectiveProjectId((line as { projectId?: string | null }).projectId, header.projectId);
    return projectId === posted.projectId ? [] : [{ projectId, movementId: posted.movementId }];
  });
  if (!moved.length) return;
  assertDateNotLocked(sqlite, header.date, config.lockLabel);
  const update = sqlite.prepare("UPDATE inventory_movements SET project_id = ? WHERE id = ?");
  for (const { projectId, movementId } of moved) update.run(projectId, movementId);
  config.projectsChanged?.(sqlite, header);
}

function logStockDocument(
  config: Pick<StockDocumentConfig<never, never, never>, "sourceType" | "lockLabel">,
  businessId: string, userId: string, sqlite: Sqlite, id: string, number: string,
  action: "created" | "updated" | "posted" | "voided" | "deleted", verb: string, more = "",
) {
  recordActivity(businessId, {
    userId, action, entityType: config.sourceType, entityId: id, entityNumber: number,
    summary: `${verb} ${config.lockLabel.toLowerCase()} ${number}${more}`, sqlite,
  });
}

/** The invoice and the order a stored document is on. */
function linksOf(sqlite: Sqlite, { table }: Pick<StockDocumentConfig<never, never, never>, "table">, documentId: string) {
  const side = table === "delivery_notes" ? SALES_FULFILMENT : PURCHASE_FULFILMENT;
  return sqlite.prepare(`SELECT ${side.documentInvoice} AS invoiceId, ${side.documentOrder} AS orderId FROM ${table} WHERE id = ?`).get(documentId) as { invoiceId: string | null; orderId: string | null };
}

/** Whether a delivery note or goods receipt moved stock when it was posted. */
export const hasMovedStock = (sqlite: Sqlite, sourceType: string, documentId: string) =>
  Boolean(sqlite.prepare("SELECT 1 FROM inventory_movements WHERE source_type = ? AND source_id = ? LIMIT 1").get(sourceType, documentId));

/** What a posted document can't change any more because of its stock, and what to do instead, or null. For the form. */
export function stockDocumentEditLock(sqlite: Sqlite, sourceType: "delivery_note" | "goods_receipt", document: { id: string; date: string; status: string }): EditLock | null {
  if (document.status !== "posted" || !hasMovedStock(sqlite, sourceType, document.id)) return null;
  const closed = closedPeriodText(sqlite, document.date);
  // A receipt brings its stock in at its cost.
  const amounts = sourceType === "goods_receipt" ? "quantities, costs" : "quantities";
  if (closed) return { text: `${closed} This ${sourceType.replace("_", " ")} moved stock in it: date, items, ${amounts}, location and project stay.`, held: ["dates", "goods", "projects"] };
  const text = stockHeldText(sqlite, sourceType, document.id);
  return text ? { text: text.replace("quantities", amounts), held: ["dates", "goods"] } : null;
}

/** Active, or the one the posted document `current` has already. */
function assertUsableLocation(sqlite: Sqlite, locationId: string, current?: { table: string; id: string }) {
  if (current && sqlite.prepare(`SELECT 1 FROM ${current.table} WHERE id = ? AND document_status = 'posted' AND location_id = ?`).get(current.id, locationId)) return;
  const location = sqlite.prepare("SELECT id FROM inventory_locations WHERE id = ? AND is_active = 1").get(locationId);
  if (!location) throw new Error("Choose an active inventory location.");
}

/** Reverses a posted document's movements and marks it void, stock and books on the same `day` (void-day-service.ts). Requires delete on its scope. */
export function voidStockDocument<Data extends StockInput, Line extends StockLineBase, State>(
  config: StockDocumentConfig<Data, Line, State>,
  businessId: string,
  userId: string,
  documentId: string,
  options: { day?: string } = {},
) {
  assertMutationPermission(businessId, userId, config.scope, "delete");
  const { sqlite } = getBusinessDb(businessId, userId);
  const now = new Date().toISOString();

  sqlite.transaction(() => {
    const header = sqlite
      .prepare(`SELECT ${config.numberColumn} AS number, date, location_id, updates_stock, project_id, document_status FROM ${config.table} WHERE id = ?`)
      .get(documentId) as VoidHeader | undefined;
    if (!header) throw new Error(`${config.label} not found.`);
    if (header.document_status !== "posted") throw new Error(`Only a posted ${config.label} can be cancelled.`);
    keepVersion(sqlite, { type: config.sourceType, id: documentId, action: "voided", userId });
    // A paper that moved nothing is in no month.
    const day = hasMovedStock(sqlite, config.sourceType, documentId) ? chosenVoidDay(sqlite, { type: config.sourceType, id: documentId, date: header.date }, options.day) : null;
    assertInventorySourceIsLatest(sqlite, config.sourceType, documentId, "void");

    const lines = sqlite.prepare(`
      SELECT l.id, l.item_id, l.quantity_micros, l.project_id,
        im.unit_cost_micros, im.value_delta_minor
      FROM ${config.lines.table} l
      INNER JOIN inventory_movements im
        ON im.source_type = '${config.sourceType}' AND im.source_line_id = l.id
      WHERE l.${config.lines.parentColumn} = ? AND l.item_id IS NOT NULL
      ORDER BY l.position
    `).all(documentId) as VoidLine[];
    const locationId = header.location_id;
    // Nothing to put back when it never moved stock; a service on it never did.
    const movements = sqlite.prepare("SELECT COUNT(*) FROM inventory_movements WHERE source_type = ? AND source_id = ?").pluck().get(config.sourceType, documentId) as number;
    const moved = header.updates_stock && locationId ? lines : [];
    if (header.updates_stock && moved.length !== movements) throw new Error(config.missingMovementMessage);
    if (moved.length) assertMutationPermission(businessId, userId, "inventory", "post");

    for (const line of moved) {
      config.beforeVoidLine?.(sqlite, line, locationId!);
      insertInventoryMovement(sqlite, {
        date: day?.day ?? header.date,
        itemId: line.item_id,
        locationId: locationId!,
        movementType: config.movementType,
        quantityDeltaMicros: config.direction === "out" ? line.quantity_micros : -line.quantity_micros,
        unitCostMicros: line.unit_cost_micros,
        valueDeltaMinor: -line.value_delta_minor,
        sourceType: `${config.sourceType}_void`,
        sourceId: documentId,
        sourceLineId: line.id,
        projectId: line.project_id ?? header.project_id,
        description: `Cancel ${header.number}`,
        createdAt: now,
      });
    }
    if (day) config.afterVoidMovements?.(sqlite, { ...header, id: documentId }, day);
    sqlite.prepare(`UPDATE ${config.table} SET document_status = 'void', voided_at = ?, updated_at = ? WHERE id = ?`).run(now, now, documentId);
    const { invoiceId, orderId } = linksOf(sqlite, config, documentId);
    // Also when it was on paper only: the bill's other receipts have more of the bill now.
    if (invoiceId) config.afterStockChanged?.(sqlite, [invoiceId]);
    if (moved.length) {
      config.afterGoodsMoved?.(sqlite, { businessId, userId }, { invoiceIds: [invoiceId], orderIds: [orderId] });
    }
    settleStock(sqlite, { businessId, userId }, { itemIds: lines.map((line) => line.item_id), ...(config.sourceType === "goods_receipt" ? { received: true, billIds: [invoiceId], orderIds: [orderId] } : {}) });
    logStockDocument(config, businessId, userId, sqlite, documentId, header.number, "voided", "Cancelled", day ? onDayText(day) : "");
  }).immediate();
}

/** Deletes a draft. Requires delete on its scope. */
export function deleteStockDocument<Data extends StockInput, Line extends StockLineBase, State>(
  config: StockDocumentConfig<Data, Line, State>,
  businessId: string,
  userId: string,
  documentId: string,
) {
  assertDeleteDraftPermission(businessId, userId, config.scope, documentId);
  const { sqlite, paths } = getBusinessDb(businessId, userId);
  const row = sqlite.prepare(`SELECT document_status, ${config.numberColumn} AS number FROM ${config.table} WHERE id = ?`).get(documentId) as { document_status: string; number: string } | undefined;
  if (!row) throw new Error(`${config.label} not found.`);
  if (row.document_status !== "draft") throw new Error(`Only draft ${config.pluralLabel} can be deleted.`);
  const filesToRemove = sqlite.transaction(() => {
    const files = detachDocumentAttachmentsInTransaction(sqlite, config.sourceType, documentId);
    sqlite.prepare(`DELETE FROM custom_field_values WHERE entity_id = ? OR entity_id IN (SELECT id FROM ${config.lines.table} WHERE ${config.lines.parentColumn} = ?)`).run(documentId, documentId);
    sqlite.prepare(`DELETE FROM ${config.table} WHERE id = ?`).run(documentId);
    logStockDocument(config, businessId, userId, sqlite, documentId, row.number, "deleted", "Deleted draft");
    return files;
  }).immediate();
  removeStoredFiles(paths.attachments, filesToRemove);
}

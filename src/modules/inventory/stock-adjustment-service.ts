import { chosenVoidDay, onDayText, takeOutOfBooks } from "@/modules/accounting/services/void-day-service";
import { maySeeCosts } from "./item-costs";
import { keepVersion } from "@/modules/history/history-service";
import { assertUnchanged } from "@/modules/shared/record-version";
import { assertDocumentCapacity } from "@/core/permissions/document-caps";
import { assertPostDraftPermission, assertSavePermission, assertMutationPermission, assertDeleteDraftPermission } from "@/core/permissions/mutation-permissions";
import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import {
  minorToInput,
  parseMoneyToMinor,
  quantityMicrosToInput,
} from "@/modules/accounting/calculations/money";
import { allocateNumber } from "@/modules/accounting/services/numbering-service";
import { postTransaction } from "@/modules/accounting/services/posting-service";
import { ensureOpeningBalanceEquityAccount, hasOpeningBalance } from "@/modules/accounting/services/opening-balances-service";
import { assertDateNotLocked, closedPeriodText } from "@/modules/accounting/services/financial-lock-service";
import { stockItemSql } from "./stock-items";
import { settleStock } from "./stock-settling";
import { validateProjectReferences } from "@/modules/projects/project-validation";
import {
  assertInventoryPostingOrder,
  assertInventorySourceIsLatest,
  stockHeldText,
} from "./inventory-chronology";
import type {
  InventoryDocumentIntent,
  InventoryDocumentStatus,
} from "./inventory-document";
import { blankLocationId, USES_LOCATIONS_SQL } from "./inventory-location-service";
import { stockAdjustmentInputSchema, type StockAdjustmentInput } from "./stock-adjustment-input";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import {
  averageUnitCostMicros,
  deleteSourceMovements,
  getStockBalance,
  insertInventoryMovement,
  issueValueMinor,
  receivedValueMinor,
  unitCostMinorToMicros,
  valueAtAverageCostMinor,
} from "./inventory-valuation";

export type { InventoryDocumentIntent } from "./inventory-document";

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];

const isOpeningBalance = (reason: string) => reason.toLowerCase() === "opening balance";

function parseSignedQuantity(value: string) {
  const sign = value.startsWith("-") ? -1 : 1;
  const normalized = value.replace(/^[+-]/, "");
  const [whole, fraction = ""] = normalized.split(".");
  const micros = Number(BigInt(`${whole}${fraction.padEnd(4, "0")}`));
  if (!Number.isSafeInteger(micros)) throw new Error("Quantity is too large.");
  return sign * micros;
}

export function listStockAdjustments(businessId: string, userId: string) {
  const costs = maySeeCosts(businessId, userId);
  const rows = getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT sa.*, i.name AS item_name, i.sku, (SELECT u.code FROM units_of_measure u WHERE u.id = i.unit_id) AS unit_name, l.code AS location_code,
      ${costs ? "" : "0 * "}COALESCE((
        SELECT value_delta_minor
        FROM inventory_movements m
        WHERE m.source_type = 'stock_adjustment' AND m.source_id = sa.id
      ), 0) AS value_minor
    FROM stock_adjustments sa
    INNER JOIN inventory_items i ON i.id = sa.item_id
    LEFT JOIN inventory_locations l ON l.id = sa.location_id AND ${USES_LOCATIONS_SQL}
    ORDER BY sa.date DESC, sa.created_at DESC, sa.rowid DESC
  `).all() as Record<string, unknown>[];
  return costs ? rows : rows.map((row): Record<string, unknown> => ({ ...row, unit_cost_minor: null }));
}

export function getStockAdjustment(
  businessId: string,
  userId: string,
  adjustmentId: string,
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const adjustment = sqlite.prepare(`
    SELECT sa.*, i.name AS item_name, i.sku, (SELECT u.code FROM units_of_measure u WHERE u.id = i.unit_id) AS unit_name,
      i.inventory_asset_account_id, l.code AS location_code, l.name AS location_name,
      ${maySeeCosts(businessId, userId) ? "" : "0 * "}COALESCE((
        SELECT value_delta_minor
        FROM inventory_movements m
        WHERE m.source_type = 'stock_adjustment' AND m.source_id = sa.id
      ), 0) AS value_minor
    FROM stock_adjustments sa
    INNER JOIN inventory_items i ON i.id = sa.item_id
    LEFT JOIN inventory_locations l ON l.id = sa.location_id AND ${USES_LOCATIONS_SQL}
    WHERE sa.id = ?
  `).get(adjustmentId) as Record<string, unknown> | undefined;
  if (!adjustment) return null;
  const journal = sqlite.prepare(`
    SELECT id, entry_number
    FROM journal_entries
    WHERE source_type = 'stock_adjustment' AND source_id = ?
  `).get(adjustmentId) as { id: string; entry_number: string } | undefined;
  return { adjustment, journal: journal ?? null, editLock: adjustment.document_status === "posted" ? adjustmentEditLock(sqlite, adjustmentId, String(adjustment.date)) : null };
}

/** What a posted adjustment can't change any more, or null. For the form. */
function adjustmentEditLock(sqlite: Sqlite, adjustmentId: string, date: string): string | null {
  const closed = closedPeriodText(sqlite, date);
  return closed ? `${closed} Only the notes can be changed.` : stockHeldText(sqlite, "stock_adjustment", adjustmentId);
}

function postAdjustment(
  sqlite: Sqlite,
  adjustment: {
    id: string;
    number: string;
    date: string;
    locationId: string;
    itemId: string;
    quantityDelta: number;
    reason: string;
    projectId: string | null;
    /** The expense account chosen on it; null: the inventory adjustment account. */
    accountId: string | null;
    unitCostMinor: number | null;
    createdAt: string;
  },
  replace: boolean,
  /** What the posted adjustment moved, when that stays: only its reason, account or project is changed. */
  kept: { valueMinor: number } | null = null,
) {
  const item = sqlite.prepare(`
    SELECT name, (SELECT u.code FROM units_of_measure u WHERE u.id = inventory_items.unit_id) AS unit_name, inventory_asset_account_id
    FROM inventory_items
    WHERE id = ?
  `).get(adjustment.itemId) as {
    name: string;
    unit_name: string;
    inventory_asset_account_id: string;
  } | undefined;
  if (!item?.inventory_asset_account_id) {
    throw new Error("Inventory asset account is not configured.");
  }
  // Stock the business starts with is neither income nor a saving: it goes against equity, like the other opening balances.
  const opening = isOpeningBalance(adjustment.reason);
  if (opening && !kept && hasOpeningBalance(sqlite, item.inventory_asset_account_id)) {
    throw new Error("The opening balances already have an amount for this item's inventory account, so its opening stock would count twice. Clear that amount in Settings > Opening balances first.");
  }
  const contraAccountId = opening ? ensureOpeningBalanceEquityAccount(sqlite) : adjustment.accountId ?? (sqlite.prepare(`
    SELECT inventory_adjustment_account_id AS id
    FROM business_accounting_settings
    WHERE id = 'default'
  `).get() as { id: string | null } | undefined)?.id;
  if (!contraAccountId) throw new Error("Inventory adjustment account is not configured.");

  const balance = getStockBalance(sqlite, adjustment.itemId, adjustment.locationId);
  let value: number;
  let unitCostMicros = 0;
  if (kept) {
    value = kept.valueMinor;
  } else if (adjustment.quantityDelta > 0) {
    if (opening) {
      if (adjustment.unitCostMinor == null || adjustment.unitCostMinor <= 0) {
        throw new Error("Opening Balance requires a unit cost greater than zero.");
      }
      value = receivedValueMinor(adjustment.quantityDelta, adjustment.unitCostMinor);
      unitCostMicros = unitCostMinorToMicros(adjustment.unitCostMinor);
    } else {
      if (balance.quantityMicros <= 0 || balance.valueMinor <= 0) {
        throw new Error("Use Opening Balance with a unit cost when no valued stock exists.");
      }
      value = valueAtAverageCostMinor(balance, adjustment.quantityDelta);
      unitCostMicros = averageUnitCostMicros(balance.valueMinor, balance.quantityMicros);
    }
  } else {
    const quantity = -adjustment.quantityDelta;
    if (quantity > balance.quantityMicros) {
      throw new Error(
        `Cannot adjust out ${quantityMicrosToInput(quantity)} ${item.unit_name}. `
        + `Only ${quantityMicrosToInput(balance.quantityMicros)} ${item.unit_name} are available.`,
      );
    }
    value = issueValueMinor(balance, quantity);
    unitCostMicros = averageUnitCostMicros(value, quantity);
  }

  const positive = adjustment.quantityDelta > 0;
  const description = `${adjustment.number} · ${adjustment.reason}`;
  if (kept) sqlite.prepare("UPDATE inventory_movements SET project_id = ?, description = ? WHERE source_type = 'stock_adjustment' AND source_id = ?").run(adjustment.projectId, description, adjustment.id);
  else insertInventoryMovement(sqlite, {
    date: adjustment.date,
    itemId: adjustment.itemId,
    locationId: adjustment.locationId,
    movementType: opening ? "opening_balance" : positive ? "adjustment_in" : "adjustment_out",
    quantityDeltaMicros: adjustment.quantityDelta,
    unitCostMicros,
    valueDeltaMinor: positive ? value : -value,
    sourceType: "stock_adjustment",
    sourceId: adjustment.id,
    projectId: adjustment.projectId,
    description,
    createdAt: adjustment.createdAt,
  });

  const lines = positive
    ? [
        {
          accountId: item.inventory_asset_account_id,
          description: `Inventory adjustment ${adjustment.number}`,
          debitMinor: value,
          reference: adjustment.number,
        },
        {
          accountId: contraAccountId,
          description: adjustment.reason,
          creditMinor: value,
          projectId: adjustment.projectId,
          reference: adjustment.number,
        },
      ]
    : [
        {
          accountId: contraAccountId,
          description: adjustment.reason,
          debitMinor: value,
          projectId: adjustment.projectId,
          reference: adjustment.number,
        },
        {
          accountId: item.inventory_asset_account_id,
          description: `Inventory adjustment ${adjustment.number}`,
          creditMinor: value,
          reference: adjustment.number,
        },
      ];
  postTransaction(sqlite, {
    sourceType: "stock_adjustment",
    sourceId: adjustment.id,
    date: adjustment.date,
    description: `Stock Adjustment ${adjustment.number}`,
    lines,
    replace,
  });
}

type PostedAdjustment = {
  date: string; location_id: string; item_id: string; quantity_delta_micros: number; unit_cost_minor: number | null;
  reason: string; account_id: string | null; project_id: string | null; value_delta_minor: number;
};
const postedAdjustment = (sqlite: Sqlite, id: string) =>
  sqlite.prepare(`SELECT sa.date, sa.location_id, sa.item_id, sa.quantity_delta_micros, sa.unit_cost_minor, sa.reason, sa.account_id, sa.project_id, m.value_delta_minor
    FROM stock_adjustments sa INNER JOIN inventory_movements m ON m.source_type = 'stock_adjustment' AND m.source_id = sa.id
    WHERE sa.id = ? AND sa.document_status = 'posted'`).get(id) as PostedAdjustment | undefined;

export function saveStockAdjustment(
  businessId: string,
  userId: string,
  input: StockAdjustmentInput,
  intent: InventoryDocumentIntent,
  adjustmentId?: string,
  /** A draft posted from its page as it was saved: that takes the right to post and no more. */
  asSaved = false,
) {
  if (asSaved) assertPostDraftPermission(businessId, userId, "inventory", false);
  else assertSavePermission(businessId, userId, "inventory", adjustmentId, intent);
  const data = stockAdjustmentInputSchema.parse(input);
  const context = getBusinessDb(businessId, userId);
  const quantityDelta = parseSignedQuantity(data.quantityChange);
  const unitCostMinor = data.unitCost
    ? parseMoneyToMinor(data.unitCost, "Unit cost")
    : null;
  const now = new Date().toISOString();
  const id = adjustmentId ?? randomUUID();

  context.sqlite.transaction(() => {
    const posted = adjustmentId ? postedAdjustment(context.sqlite, adjustmentId) : undefined;
    // What the posted one has already stays, although it was made inactive since.
    const item = context.sqlite.prepare(`SELECT i.name, i.is_active, i.item_type, ${stockItemSql("i")} AS in_stock FROM inventory_items i WHERE i.id = ?`).get(data.itemId) as { name: string; is_active: number; item_type: string; in_stock: number } | undefined;
    if (!item || (!item.is_active && posted?.item_id !== data.itemId)) throw new Error("Choose an active inventory item.");
    if (!item.in_stock && posted?.item_id !== data.itemId) throw new Error(item.item_type === "S" ? `${item.name} is a service, so it has no stock. Make it goods first.` : `The stock of ${item.name} isn't tracked. Tick "Track stock" on the item first.`);
    const accountId = isOpeningBalance(data.reason) ? null : data.accountId || null;
    if (accountId && accountId !== posted?.account_id && !context.sqlite.prepare("SELECT 1 FROM accounts WHERE id = ? AND is_active = 1 AND type = 'expense'").get(accountId)) {
      throw new Error("Choose an active expense account.");
    }
    if (!data.locationId) data.locationId = blankLocationId(context.sqlite, adjustmentId ? { table: "stock_adjustments", id: adjustmentId } : undefined);
    const location = context.sqlite.prepare("SELECT is_active FROM inventory_locations WHERE id = ?").get(data.locationId) as { is_active: number } | undefined;
    if (!location || (!location.is_active && posted?.location_id !== data.locationId)) throw new Error("Choose an active inventory location.");
    validateProjectReferences(context.sqlite, {
      headerProjectId: data.projectId,
      lineProjectIds: [],
      keptProjectIds: [posted?.project_id],
    });
    // The stock stays as it was moved; only words, the account or the project change.
    const kept = posted && posted.date === data.date && posted.location_id === data.locationId && posted.item_id === data.itemId
      && posted.quantity_delta_micros === quantityDelta && posted.unit_cost_minor === unitCostMinor && isOpeningBalance(posted.reason) === isOpeningBalance(data.reason)
      ? { valueMinor: Math.abs(posted.value_delta_minor) } : null;
    // Saving opening stock also moves an old entry to equity, unless its period is closed.
    const onlyNotes = kept && (!isOpeningBalance(data.reason) || closedPeriodText(context.sqlite, data.date)) && posted?.reason === data.reason && posted.account_id === accountId && posted.project_id === (data.projectId || null);

    let number: string;
    let wasPosted = false;
    let shouldPost = intent === "post";
    let oldMovement: { item_id: string; location_id: string } | undefined;
    if (adjustmentId) {
      const current = context.sqlite.prepare(`
        SELECT adjustment_number, document_status, date
        FROM stock_adjustments
        WHERE id = ?
      `).get(adjustmentId) as {
        adjustment_number: string;
        document_status: InventoryDocumentStatus;
        date: string;
      } | undefined;
      if (!current) throw new Error("Stock adjustment not found.");
      if (current.document_status === "void") {
        throw new Error("A cancelled stock adjustment cannot be edited.");
      }
      assertUnchanged(context.sqlite, "stock_adjustments", adjustmentId, data.version, "stock adjustment");
      keepVersion(context.sqlite, { type: "stock_adjustment", id: adjustmentId, action: "edited", userId });
      if (!onlyNotes) assertDateNotLocked(context.sqlite, current.date, "Stock adjustment");
      number = current.adjustment_number;
      wasPosted = current.document_status === "posted";
      shouldPost = wasPosted || intent === "post";
      if (wasPosted && !kept) {
        assertInventorySourceIsLatest(context.sqlite, "stock_adjustment", adjustmentId, "edit");
        oldMovement = context.sqlite.prepare(`
          SELECT item_id, location_id
          FROM inventory_movements
          WHERE source_type = 'stock_adjustment' AND source_id = ?
        `).get(adjustmentId) as { item_id: string; location_id: string } | undefined;
        if (!oldMovement) {
          throw new Error("The posted stock adjustment movement could not be found.");
        }
      }
    } else {
      number = allocateNumber(context.sqlite, "stockAdjustment");
    }

    if (!onlyNotes) assertDateNotLocked(context.sqlite, data.date, "Stock adjustment");

    if (shouldPost) assertMutationPermission(businessId, userId, "inventory", "post");
    if (shouldPost && !kept) {
      assertInventoryPostingOrder(
        context.sqlite,
        data.date,
        [{ itemId: data.itemId, locationId: data.locationId }],
        { sourceType: "stock_adjustment", sourceId: id },
      );
    }
    if (wasPosted && oldMovement) {
      deleteSourceMovements(context.sqlite, "stock_adjustment", id);
      const replacementQuantity = oldMovement.item_id === data.itemId
        && oldMovement.location_id === data.locationId
        ? quantityDelta
        : 0;
      const nextOldBalance = getStockBalance(
        context.sqlite,
        oldMovement.item_id,
        oldMovement.location_id,
      ).quantityMicros + replacementQuantity;
      if (nextOldBalance < 0) {
        throw new Error("Cannot edit this stock adjustment because the stock has already been consumed.");
      }
    }

    if (adjustmentId) {
      context.sqlite.prepare(`
        UPDATE stock_adjustments
        SET date = ?, location_id = ?, item_id = ?, quantity_delta_micros = ?,
          unit_cost_minor = ?, reason = ?, account_id = ?, project_id = ?, notes = ?, updated_at = ?
        WHERE id = ?
      `).run(
        data.date,
        data.locationId,
        data.itemId,
        quantityDelta,
        unitCostMinor,
        data.reason,
        accountId,
        data.projectId || null,
        data.notes || null,
        now,
        adjustmentId,
      );
    } else {
      assertDocumentCapacity(businessId, context.sqlite, "stock_adjustments");
      context.sqlite.prepare(`
        INSERT INTO stock_adjustments (
          id, adjustment_number, date, location_id, item_id, quantity_delta_micros,
          unit_cost_minor, reason, account_id, project_id, notes, document_status, created_by,
          created_at, updated_at, posted_at, voided_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, NULL, NULL)
      `).run(
        id,
        number,
        data.date,
        data.locationId,
        data.itemId,
        quantityDelta,
        unitCostMinor,
        data.reason,
        accountId,
        data.projectId || null,
        data.notes || null,
        userId,
        now,
        now,
      );
    }

    if (shouldPost && !onlyNotes) {
      postAdjustment(context.sqlite, {
        id,
        number,
        date: data.date,
        locationId: data.locationId,
        itemId: data.itemId,
        quantityDelta,
        reason: data.reason,
        projectId: data.projectId || null,
        accountId,
        unitCostMinor,
        createdAt: now,
      }, wasPosted, kept);
      context.sqlite.prepare(`
        UPDATE stock_adjustments
        SET document_status = 'posted', posted_at = COALESCE(posted_at, ?)
        WHERE id = ?
      `).run(now, id);
      settleStock(context.sqlite, { businessId, userId }, { itemIds: [data.itemId, posted?.item_id] });
    }

    recordActivity(businessId, {
      userId,
      action: shouldPost ? "posted" : (adjustmentId ? "updated" : "created"),
      entityType: "stock_adjustment",
      entityId: id,
      entityNumber: number,
      summary: `${shouldPost ? "Posted" : (adjustmentId ? "Updated" : "Created")} stock adjustment ${number} (${data.reason})`,
      details: { adjustmentNumber: number, itemId: data.itemId, reason: data.reason, locationId: data.locationId, accountId },
      sqlite: context.sqlite,
    });
  }).immediate();

  return id;
}

/** Posts a draft as it was saved (from its page or its list). */
export function postDraftStockAdjustment(businessId: string, userId: string, adjustmentId: string) {
  assertPostDraftPermission(businessId, userId, "inventory", false);
  const record = getStockAdjustment(businessId, userId, adjustmentId);
  if (!record) throw new Error("Stock adjustment not found.");
  if (record.adjustment.document_status !== "draft") throw new Error("Only a draft stock adjustment can be posted.");
  return saveStockAdjustment(businessId, userId, stockAdjustmentToInput(record), "post", adjustmentId, true);
}

/** `day`: when it leaves stock and books (void-day-service.ts). */
export function voidStockAdjustment(
  businessId: string,
  userId: string,
  adjustmentId: string,
  options: { day?: string } = {},
) {
  assertMutationPermission(businessId, userId, "inventory", "delete");
  const context = getBusinessDb(businessId, userId);
  const now = new Date().toISOString();

  context.sqlite.transaction(() => {
    const adjustment = context.sqlite.prepare(`
      SELECT adjustment_number, date, location_id, item_id, project_id, document_status
      FROM stock_adjustments
      WHERE id = ?
    `).get(adjustmentId) as {
      adjustment_number: string;
      date: string;
      location_id: string;
      item_id: string;
      project_id: string | null;
      document_status: InventoryDocumentStatus;
    } | undefined;
    if (!adjustment) throw new Error("Stock adjustment not found.");
    if (adjustment.document_status !== "posted") {
      throw new Error("Only a posted stock adjustment can be cancelled.");
    }
    const source = { type: "stock_adjustment", id: adjustmentId, date: adjustment.date };
    const day = chosenVoidDay(context.sqlite, source, options.day);
    assertInventorySourceIsLatest(context.sqlite, "stock_adjustment", adjustmentId, "void");

    const movement = context.sqlite.prepare(`
      SELECT quantity_delta_micros, unit_cost_micros, value_delta_minor
      FROM inventory_movements
      WHERE source_type = 'stock_adjustment' AND source_id = ?
    `).get(adjustmentId) as {
      quantity_delta_micros: number;
      unit_cost_micros: number;
      value_delta_minor: number;
    } | undefined;
    if (!movement) throw new Error("The original stock movement could not be found.");

    const reverseQuantity = -movement.quantity_delta_micros;
    if (
      reverseQuantity < 0
      && getStockBalance(context.sqlite, adjustment.item_id, adjustment.location_id).quantityMicros
        < -reverseQuantity
    ) {
      throw new Error("Cannot cancel this stock adjustment because the stock has already been consumed.");
    }
    insertInventoryMovement(context.sqlite, {
      date: day.day,
      itemId: adjustment.item_id,
      locationId: adjustment.location_id,
      movementType: reverseQuantity > 0 ? "adjustment_in" : "adjustment_out",
      quantityDeltaMicros: reverseQuantity,
      unitCostMicros: movement.unit_cost_micros,
      valueDeltaMinor: -movement.value_delta_minor,
      sourceType: "stock_adjustment_void",
      sourceId: adjustmentId,
      projectId: adjustment.project_id,
      description: `Cancel ${adjustment.adjustment_number}`,
      createdAt: now,
    });
    keepVersion(context.sqlite, { type: "stock_adjustment", id: adjustmentId, action: "voided" });
    takeOutOfBooks(context.sqlite, source, day);
    context.sqlite.prepare(`
      UPDATE stock_adjustments
      SET document_status = 'void', voided_at = ?, updated_at = ?
      WHERE id = ?
    `).run(now, now, adjustmentId);
    settleStock(context.sqlite, { businessId, userId }, { itemIds: [adjustment.item_id] });

    recordActivity(businessId, {
      userId,
      action: "voided",
      entityType: "stock_adjustment",
      entityId: adjustmentId,
      entityNumber: adjustment.adjustment_number,
      summary: `Cancelled stock adjustment ${adjustment.adjustment_number}${onDayText(day)}`,
      details: { adjustmentNumber: adjustment.adjustment_number, itemId: adjustment.item_id },
      sqlite: context.sqlite,
    });
  }).immediate();
}

export function deleteStockAdjustment(
  businessId: string,
  userId: string,
  adjustmentId: string,
) {
  assertDeleteDraftPermission(businessId, userId, "inventory", adjustmentId);
  const { sqlite } = getBusinessDb(businessId, userId);
  const adjustment = sqlite
    .prepare("SELECT adjustment_number, document_status, date FROM stock_adjustments WHERE id = ?")
    .get(adjustmentId) as { adjustment_number: string; document_status: string; date: string } | undefined;
  if (!adjustment) throw new Error("Stock adjustment not found.");
  if (adjustment.document_status !== "draft") {
    throw new Error("Only draft stock adjustments can be deleted.");
  }
  assertDateNotLocked(sqlite, adjustment.date, "Stock adjustment");
  sqlite.prepare("DELETE FROM stock_adjustments WHERE id = ?").run(adjustmentId);

  recordActivity(businessId, {
    userId,
    action: "deleted",
    entityType: "stock_adjustment",
    entityId: adjustmentId,
    entityNumber: adjustment.adjustment_number,
    summary: `Deleted draft stock adjustment ${adjustment.adjustment_number}`,
    sqlite,
  });
}

export function stockAdjustmentToInput(
  record: NonNullable<ReturnType<typeof getStockAdjustment>>,
): StockAdjustmentInput {
  const adjustment = record.adjustment;
  return {
    date: String(adjustment.date),
    locationId: String(adjustment.location_id),
    itemId: String(adjustment.item_id),
    quantityChange: quantityMicrosToInput(Number(adjustment.quantity_delta_micros)),
    unitCost: adjustment.unit_cost_minor == null
      ? ""
      : minorToInput(Number(adjustment.unit_cost_minor)),
    reason: String(adjustment.reason),
    accountId: String(adjustment.account_id ?? ""),
    projectId: String(adjustment.project_id ?? ""),
    notes: String(adjustment.notes ?? ""),
  };
}

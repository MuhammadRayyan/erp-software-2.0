import type Database from "better-sqlite3";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getCurrencyMinorUnit, minorToDecimalString } from "@/core/format";
import { requirePermission, requireSavePermission } from "@/core/permissions/require-module";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { getCurrency } from "@/modules/currency/currency";
import type { InventoryDocumentIntent } from "@/modules/inventory/inventory-document";
import { inventoryErrorMessage } from "@/modules/inventory/inventory-error";

/**
 * Helpers shared by the server actions of the trade, stock and settlement
 * documents (quotes, orders, invoices, credit / debit notes, receipts,
 * supplier payments, delivery notes, goods receipts): error results, path
 * revalidation, redirect URLs with notices, and turning a stored document
 * back into form input for duplicate / convert flows.
 */

export { actionErrorMessage } from "@/lib/action-result";

/** Revalidates a document list (`basePath`) and the detail pages of `ids`. */
export function revalidateDocumentPaths(basePath: string, ...ids: (string | null | undefined)[]) {
  revalidatePath(basePath);
  for (const id of ids) if (id) revalidatePath(`${basePath}/${id}`);
}

/** A business page: `/b/<businessId>/<section>` (e.g. `sales/invoices`). */
export function businessPath(businessId: string, section: string) {
  return `/b/${businessId}/${section}`;
}

/**
 * A page related to a document, relative to the business root: a section
 * (`"overview"`) revalidates that page; `{ layout }` revalidates the layout,
 * i.e. every page under it.
 */
export type RelatedDocumentPath = string | { layout: string };

/** Pages that show document status counts: the approvals inbox and the overview. */
export const APPROVALS_AND_OVERVIEW: readonly RelatedDocumentPath[] = ["approvals", "overview"];

/**
 * Every path `revalidateBusinessDocument` revalidates, in order: the document
 * list, the detail page of each non-empty id, then the related pages.
 */
export function businessDocumentPaths(
  businessId: string,
  section: string,
  ids: readonly (string | null | undefined)[] = [],
  related: readonly RelatedDocumentPath[] = [],
): { path: string; type?: "layout" }[] {
  const basePath = businessPath(businessId, section);
  return [
    { path: basePath },
    ...ids.filter((id): id is string => Boolean(id)).map((id) => ({ path: `${basePath}/${id}` })),
    ...related.map((entry) =>
      typeof entry === "string"
        ? { path: businessPath(businessId, entry) }
        : { path: businessPath(businessId, entry.layout), type: "layout" as const },
    ),
  ];
}

/**
 * Revalidates a business document's list (`/b/<businessId>/<section>`), the
 * detail pages of `ids` and `related` pages such as the overview, approvals,
 * or the invoice list a payment settles.
 */
export function revalidateBusinessDocument(
  businessId: string,
  section: string,
  ids: readonly (string | null | undefined)[] = [],
  related: readonly RelatedDocumentPath[] = [],
) {
  for (const { path, type } of businessDocumentPaths(businessId, section, ids, related)) {
    if (type) revalidatePath(path, type);
    else revalidatePath(path);
  }
}

/**
 * A page URL with query parameters in the given order, each value
 * URI-encoded; undefined values are left out.
 * `documentUrl(path, { notice: "Draft saved" })` → `path?notice=Draft%20saved`.
 */
export function documentUrl(path: string, params: Record<string, string | number | undefined> = {}) {
  const query = Object.entries(params)
    .filter((entry): entry is [string, string | number] => entry[1] !== undefined)
    .map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`)
    .join("&");
  return query ? `${path}?${query}` : path;
}

/**
 * The notice after saving a document that can go through approval:
 * pending approval → "Submitted for approval"; posted → `posted`; otherwise `draft`.
 */
export function savedDocumentNotice(status: string | null | undefined, notices: { posted: string; draft: string }) {
  if (status === "pending_approval") return "Submitted for approval";
  return status === "posted" ? notices.posted : notices.draft;
}

/** The currency's configured minor unit, falling back to the built-in table. */
export function documentCurrencyMinorUnit(sqlite: Database.Database, currencyCode: string) {
  try {
    return getCurrency(sqlite, currencyCode, false).minor_unit;
  } catch {
    return getCurrencyMinorUnit(currencyCode);
  }
}

/**
 * The ledger account a new invoice line starts with when it comes from a quote
 * or order (which store none): the business default from Accounting settings.
 * Item lines post to the item's own account whatever this is.
 */
export function defaultInvoiceLineAccountId(sqlite: Database.Database, direction: "sales" | "purchases", formDefaultAccountId?: string | null) {
  // The invoice form's own default (Form defaults) wins when it is still an active account of the right type.
  if (formDefaultAccountId) {
    const chosen = sqlite.prepare("SELECT id FROM accounts WHERE id = ? AND type = ? AND is_active = 1")
      .get(formDefaultAccountId, direction === "sales" ? "income" : "expense") as { id: string } | undefined;
    if (chosen) return chosen.id;
  }
  const row = sqlite.prepare(`
    SELECT a.id FROM business_accounting_settings s
    JOIN accounts a ON a.id = s.${direction === "sales" ? "default_sales_account_id" : "default_purchase_expense_account_id"}
    WHERE s.id = 'default' AND a.is_active = 1
  `).get() as { id: string } | undefined;
  if (row) return row.id;
  const first = sqlite.prepare("SELECT id FROM accounts WHERE type = ? AND is_active = 1 ORDER BY name LIMIT 1")
    .get(direction === "sales" ? "income" : "expense") as { id: string } | undefined;
  return first?.id ?? "";
}

type StoredPricedLine = {
  itemId: string | null;
  description: string;
  quantityMicros: number;
  discountType: string | null;
  discountValue: string | null;
  unitPriceMinor: number;
  taxCodeId: string | null;
  projectId: string | null;
  customFields?: Record<string, string>;
};

type PricedLineInput = {
  itemId: string;
  description: string;
  quantity: string;
  discountType: "none" | "percentage" | "fixed";
  discountValue: string;
  unitPrice: string;
  taxCodeId: string;
  projectId: string;
  customFields?: Record<string, string>;
};

/**
 * Stored quote/order lines → form input lines for another document.
 * `minorUnit` is passed when duplicating (configured currency precision);
 * `customFields` copies line custom field values (duplicates only).
 */
export function pricedLinesToInput(
  lines: readonly StoredPricedLine[],
  currencyCode: string,
  options: { minorUnit?: number; customFields?: boolean } = {},
): PricedLineInput[] {
  return lines.map((line) => ({
    itemId: line.itemId || "",
    description: line.description,
    quantity: quantityMicrosToInput(line.quantityMicros),
    discountType: (line.discountType || "none") as "none" | "percentage" | "fixed",
    discountValue: line.discountValue || "0",
    unitPrice: minorToDecimalString(line.unitPriceMinor, currencyCode, options.minorUnit),
    taxCodeId: line.taxCodeId || "",
    projectId: line.projectId || "",
    ...(options.customFields ? { customFields: line.customFields ?? {} } : {}),
  }));
}

/** Invoice lines from an order: every line starts on the given account (item lines post to the item's). */
export function withLineAccount<Field extends "salesAccountId" | "expenseAccountId">(
  lines: PricedLineInput[],
  field: Field,
  accountId: string,
) {
  return lines.map((line) => ({ ...line, [field]: accountId })) as (PricedLineInput & Record<Field, string>)[];
}

/** Exchange-rate fields of a stored header as form input. */
export function exchangeRateToInput(
  header: { currencyCode: string; exchangeRateToBase: string | number; exchangeRateDate: string | null; exchangeRateSource: string | null },
  fallbackSource: "Manual" | "Base",
) {
  return {
    currencyCode: header.currencyCode,
    exchangeRateToBase: String(header.exchangeRateToBase),
    exchangeRateDate: header.exchangeRateDate || "",
    exchangeRateSource: (header.exchangeRateSource || fallbackSource) as "Manual" | "CBUAE" | "Base",
  };
}

type StockActionTarget<Schema extends z.ZodType> = {
  /** Lower-case name used in messages, e.g. "goods receipt". */
  label: string;
  /** List path of the document, e.g. `/b/<id>/purchases/goods-receipts`. */
  basePath: string;
  schema: Schema;
};

/** Save action for a stock document (delivery note / goods receipt): validate, save, revalidate, redirect. */
export async function saveStockDocumentAction<Schema extends z.ZodType>(
  target: StockActionTarget<Schema>,
  businessId: string,
  documentId: string | null,
  input: unknown,
  intent: InventoryDocumentIntent,
  save: (userId: string, data: z.output<Schema>, documentId?: string) => string,
) {
  const { user } = await requireSavePermission(businessId, "inventory", documentId, intent);
  const parsed = target.schema.safeParse(input);
  if (!parsed.success) {
    return { error: `Check the ${target.label} fields and lines.`, fieldErrors: z.flattenError(parsed.error).fieldErrors };
  }
  let id: string;
  try {
    id = save(user.id, parsed.data, documentId ?? undefined);
  } catch (error) {
    return { error: inventoryErrorMessage(error, `The ${target.label} could not be saved.`) };
  }
  revalidateDocumentPaths(target.basePath, documentId, id);
  redirect(`${target.basePath}/${id}?notice=${intent === "post" ? `${target.label.charAt(0).toUpperCase()}${target.label.slice(1)} posted` : "Draft saved"}`);
}

/** Void or delete action for a stock document; requires inventory delete. */
export async function stockDocumentCommandAction(
  target: { label: string; basePath: string },
  businessId: string,
  documentId: string,
  command: "void" | "delete",
  run: (userId: string) => void,
) {
  const { user } = await requirePermission(businessId, "inventory", "delete");
  try {
    run(user.id);
    if (command === "void") revalidateDocumentPaths(target.basePath, documentId);
    else revalidateDocumentPaths(target.basePath);
    return {};
  } catch (error) {
    return { error: inventoryErrorMessage(error, `The ${target.label} could not be ${command === "void" ? "voided" : "deleted"}.`) };
  }
}

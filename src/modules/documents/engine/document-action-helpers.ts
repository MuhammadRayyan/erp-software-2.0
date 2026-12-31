import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getBusinessDb } from "@/core/db/business";
import { requirePermission, requireSavePermission, requireDeleteDraftPermission } from "@/core/permissions/require-module";
import { formatZodFieldErrors } from "@/lib/zod-errors";
import type { InventoryDocumentIntent } from "@/modules/inventory/inventory-document";
import { SourceAlreadyUsedError } from "@/modules/documents/engine/trade-document-engine";
import type { DocumentLink } from "@/lib/document-links";
import type { madeMeanwhile } from "@/modules/documents/engine/job-documents";
import type { MadeMeanwhile } from "@/modules/documents/made-meanwhile";
import { openSaved } from "@/lib/open-saved";
import { documentNotice } from "@/lib/saved-notice";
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

/** The status of a document before it is saved, for the message afterwards (`documentNotice`); undefined for a new one. */
export function recordStatus(
  businessId: string,
  userId: string,
  table: "sales_invoices" | "purchase_invoices" | "sales_credit_notes" | "debit_notes" | "purchase_quotes" | "delivery_notes" | "goods_receipts" | "stock_adjustments" | "bank_transactions" | "manual_journals",
  id: string | null | undefined,
): string | undefined {
  if (!id) return undefined;
  const row = getBusinessDb(businessId, userId).sqlite.prepare(`SELECT document_status AS status FROM ${table} WHERE id = ?`).get(id) as { status: string } | undefined;
  return row?.status;
}

/** An order can't be saved because its quote got another one meanwhile: the answer names it (`made`), and all orders the quote has now. */
export function sourceAlreadyUsed(businessId: string, error: unknown) {
  if (!(error instanceof SourceAlreadyUsedError)) return null;
  const orders = error.orders.map(({ id, number, path }) => ({ id, number, href: `/b/${businessId}${path}` }));
  return { error: error.message, made: orders.at(-1)!, orders };
}

export { defaultInvoiceLineAccountId, documentCurrencyMinorUnit, exchangeRateToInput, pricedLinesToInput, sameValidity, withLineAccount } from "./document-input-helpers";

type StockActionTarget<Schema extends z.ZodType> = {
  /** Lower-case name used in messages, e.g. "goods receipt". */
  label: string;
  /** List path of the document, e.g. `/b/<id>/purchases/goods-receipts`. */
  basePath: string;
  scope: "delivery-notes" | "goods-receipts";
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
  /** The way on when something was made of its source while the form was open. */
  meanwhile: (userId: string, data: z.output<Schema>, error: unknown) => ReturnType<typeof madeMeanwhile<never, undefined>>,
): Promise<{ error?: string; fieldErrors?: Record<string, string[]>; links?: DocumentLink[]; meanwhile?: MadeMeanwhile<never> }> {
  const { user } = await requireSavePermission(businessId, target.scope, documentId, intent);
  const parsed = target.schema.safeParse(input);
  if (!parsed.success) {
    return { error: `Check the ${target.label} fields and lines.`, fieldErrors: formatZodFieldErrors(parsed.error) };
  }
  let id: string;
  const before = recordStatus(businessId, user.id, target.scope === "delivery-notes" ? "delivery_notes" : "goods_receipts", documentId);
  try {
    id = save(user.id, parsed.data, documentId ?? undefined);
  } catch (error) {
    return meanwhile(user.id, parsed.data, error) ?? { error: inventoryErrorMessage(error, `The ${target.label} could not be saved.`) };
  }
  revalidateDocumentPaths(target.basePath, documentId, id);
  const label = `${target.label.charAt(0).toUpperCase()}${target.label.slice(1)}`;
  return openSaved(businessId, { path: `${target.basePath}/${id}`, notice: documentNotice(label, before, intent === "post" ? "posted" : "draft"), created: !documentId });
}

/** Posts a draft, voids or deletes a stock document; posting requires post on its scope, the others delete. */
export async function stockDocumentCommandAction(
  target: { label: string; basePath: string; scope: "delivery-notes" | "goods-receipts" },
  businessId: string,
  documentId: string,
  command: "post" | "void" | "delete",
  run: (userId: string) => void,
) {
  const { user } = command === "delete" ? await requireDeleteDraftPermission(businessId, target.scope, documentId) : await requirePermission(businessId, target.scope, command === "post" ? "post" : "delete");
  try {
    run(user.id);
    if (command !== "delete") revalidateDocumentPaths(target.basePath, documentId);
    else revalidateDocumentPaths(target.basePath);
    return {};
  } catch (error) {
    return { error: inventoryErrorMessage(error, `The ${target.label} could not be ${{ post: "posted", void: "voided", delete: "deleted" }[command]}.`) };
  }
}

import type { BaseStoredLine } from "@/modules/documents/document-types";
import { linePartOf, type LinePart } from "@/modules/documents/line-part";

import { addMinor, multiplyMoneyByQuantity, parseQuantityToMicros, calculateDiscount } from "@/modules/accounting/calculations/money";
import { markDocumentImagesUsed } from "@/modules/document-images/document-image-service";
import { documentSectionColumns } from "@/modules/document-sections/sections";
import { NO_DOCUMENT_DISCOUNT, normalizeDocumentDiscount, priceDocumentLines, type DocumentDiscount, type PricingLine } from "@/modules/accounting/calculations/document-pricing";
import { parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { isSelfAssessedVatCategory, selfAssessedOnSalesLineError } from "@/modules/tax/uae-vat-config";
import { FieldInputError } from "@/lib/action-result";
import { randomUUID } from "node:crypto";
import { purchaseLineAccounts } from "@/modules/accounting/services/account-use-service";
import { allocateCategoryVat, type VatGroupInfo } from "@/modules/accounting/calculations/category-vat";

export type StoredLine = BaseStoredLine & {
  id: string;
  itemId?: string | null;
  description: string;
  /** The description with its formatting, as it was typed (line-description.ts). */
  descriptionRich?: unknown;
  quantityMicros: number;
  unitPriceMinor: number;
  discountType: "none" | "percentage" | "fixed";
  discountValue: string;
  salesAccountId: string;
  expenseAccountId: string;
  taxCodeId: string;
  projectId: string | null;
  netAmountMinor: number;
  taxAmountMinor: number;
  grossAmountMinor: number;
  /** How much the document discount lowered this line's net, VAT and gross amounts. */
  documentDiscountNetMinor: number;
  documentDiscountTaxMinor: number;
  documentDiscountGrossMinor: number;
  lineIndex: number;
  customFields?: Record<string, string>;
  /** Invoices: what part of the agreement it is (line-part.ts). */
  linePart?: LinePart;
  /** It comes from a posted document (`postedLines`, `takesBack`), so what it uses may be inactive since. */
  kept?: boolean;
};

/** A line of a posted document. `amounts`: its quantity, price and discount. */
export type PostedLine = { itemId: string | null; accountId: string; taxCodeId: string; projectId: string | null; amounts: string };

const POSTED_LINES = {
  sales_invoice_lines: { parent: "invoice_id", account: "sales_account_id" },
  purchase_invoice_lines: { parent: "purchase_invoice_id", account: "expense_account_id" },
  sales_credit_note_lines: { parent: "credit_note_id", account: "sales_account_id" },
  debit_note_lines: { parent: "debit_note_id", account: "expense_account_id" },
} as const;

const amountsOf = (line: { quantityMicros: number; unitPriceMinor: number; discountType: string | null; discountValue: string | null }) =>
  [line.quantityMicros, line.unitPriceMinor, ...((line.discountType ?? "none") === "none" ? ["none"] : [line.discountType, line.discountValue])].join("|");

export function postedLinesOf(sqlite: any, table: keyof typeof POSTED_LINES, documentId: string | null | undefined): PostedLine[] {
  if (!documentId) return [];
  const { parent, account } = POSTED_LINES[table];
  const rows = sqlite.prepare(`SELECT item_id AS itemId, ${account} AS accountId, tax_code_id AS taxCodeId, project_id AS projectId, quantity_micros AS quantityMicros,
      unit_price_minor AS unitPriceMinor, discount_type AS discountType, discount_value AS discountValue
    FROM ${table} WHERE ${parent} = ? ORDER BY position`).all(documentId) as (Omit<PostedLine, "amounts"> & Parameters<typeof amountsOf>[0])[];
  return rows.map((row) => ({ itemId: row.itemId, accountId: row.accountId, taxCodeId: row.taxCodeId, projectId: row.projectId, amounts: amountsOf(row) }));
}

/**
 * How VAT is rounded (owner decision D3, E-invoicing plan 5.8):
 * - 1: VAT rounded on each line and summed (documents created before v49).
 * - 2: VAT computed once per VAT category and rate on the summed amounts, then
 *      allocated to the lines (largest remainder). Required by the PINT AE rule
 *      aligned-ibrp-s-09, which per-line rounding breaks on long invoices.
 * Documents keep the version they were issued with, so they are never recomputed.
 */
const CURRENT_CALCULATION_VERSION = 2;
export type CalculationVersion = 1 | 2;

type Config = {
  accountTypeFilter: "income" | "expense";
  taxDirection: "sales" | "purchases";
  supportItems: boolean;
  accountFieldOnLine: "salesAccountId" | "expenseAccountId";
  amountsIncludeTax: boolean;
  /** False for quotes and orders, which never post and store no line account. Defaults to true. */
  requireAccount?: boolean;
  /** Defaults to CURRENT_CALCULATION_VERSION (new documents). */
  calculationVersion?: number;
  /** Discount on the whole document; none by default. */
  documentDiscount?: DocumentDiscount;
  /**
   * The lines of the posted document that is edited or corrected by a copy. A
   * line that still is one of them keeps its account, tax code and item,
   * although they were made inactive since: the books have it there.
   */
  postedLines?: readonly PostedLine[];
  /** Items whose account is not the one of their type (`billItemAccounts`). */
  itemAccounts?: ReadonlyMap<string, string>;
  /** The lines a credit or debit note takes back, in full or in part: on their accounts, and at the VAT rate they were posted with. */
  takesBack?: readonly PostedLine[];
};

/** Version to use when saving a document: drafts move to the current version; issued documents keep theirs. */
export function calculationVersionFor(current: { documentStatus: string; calculationVersion?: number | null } | null | undefined): CalculationVersion {
  if (!current || current.documentStatus === "draft" || current.documentStatus === "pending_approval") return CURRENT_CALCULATION_VERSION;
  return current.calculationVersion === 1 ? 1 : 2;
}

/**
 * Version for a credit or debit note: an issued note keeps its own; a draft or
 * new note against an invoice or bill rounds VAT the way that document did, so
 * crediting it in full gives exactly its total (an invoice from before
 * per-category rounding would otherwise be over-credited by a fil).
 */
export function calculationVersionForNote(
  current: { documentStatus: string; calculationVersion?: number | null } | null | undefined,
  source: { calculationVersion?: number | null } | null | undefined,
): CalculationVersion {
  if (current && current.documentStatus !== "draft" && current.documentStatus !== "pending_approval") return calculationVersionFor(current);
  if (source) return source.calculationVersion === 1 ? 1 : 2;
  return CURRENT_CALCULATION_VERSION;
}

/**
 * Re-applies calculation-version-2 VAT to stored lines (e.g. after Find & Recode
 * changes a tax code). Mutates and returns the lines.
 */
export function reallocateCategoryVat<T extends { id: string; taxCodeId: string; netAmountMinor: number; taxAmountMinor: number; grossAmountMinor: number }>(
  sqlite: any,
  lines: T[],
  options: { amountsIncludeTax: boolean; taxDirection: "sales" | "purchases" },
): T[] {
  const codes = new Map((sqlite.prepare("SELECT id, rate_basis_points, vat_category FROM tax_codes").all() as { id: string; rate_basis_points: number; vat_category: string | null }[]).map((code) => [code.id, code]));
  const info = new Map<string, VatGroupInfo>();
  for (const line of lines) {
    const code = codes.get(line.taxCodeId);
    if (!code) throw new Error("A line refers to an unknown tax code.");
    const selfAssessed = code.vat_category === "reverse_charge"
      || (options.taxDirection === "purchases" && Boolean(code.vat_category) && isSelfAssessedVatCategory(code.vat_category as never));
    info.set(line.id, { key: `${code.vat_category}|${code.rate_basis_points}|${selfAssessed ? "self" : "charged"}`, rate: code.rate_basis_points, inclusive: options.amountsIncludeTax, selfAssessed });
  }
  allocateCategoryVat(lines, (line) => info.get(line.id)!);
  return lines;
}

/** Where buying an item goes: goods into inventory, a service straight into its cost, since it is never in stock. */
export const ITEM_PURCHASE_ACCOUNT_SQL = "CASE WHEN item_type = 'S' THEN cost_of_sales_account_id ELSE inventory_asset_account_id END";

export function calculateLines(
  sqlite: any,
  lines: any[],
  minorUnit: number,
  config: Config
): StoredLine[] {
  // On the purchase side also assets: a van or a laptop is bought to keep (account-use-service.ts).
  const accountById: ReadonlyMap<string, { name: string; isActive: boolean | number }> = config.requireAccount !== false && config.accountTypeFilter === "expense"
    ? purchaseLineAccounts(sqlite)
    : new Map((sqlite.prepare("SELECT id, name, is_active AS isActive FROM accounts WHERE type = ?").all(config.accountTypeFilter) as { id: string; name: string; isActive: number }[]).map((account) => [account.id, account]));

  const taxCodeRows = sqlite
    .prepare("SELECT id, name, rate_basis_points, direction, vat_category, is_active FROM tax_codes")
    .all() as { id: string; name: string; rate_basis_points: number; direction: string; vat_category: string | null; is_active: number }[];
  const taxCodeById = new Map(taxCodeRows.map((taxCode) => [taxCode.id, taxCode]));

  const itemRows = config.supportItems
    ? (sqlite.prepare(`SELECT id, ${config.accountFieldOnLine === "salesAccountId" ? "sales_account_id" : ITEM_PURCHASE_ACCOUNT_SQL} AS account_id, name, is_active FROM inventory_items`).all() as { id: string; account_id: string; name: string; is_active: number }[])
    : [];
  const itemById = new Map(itemRows.map((item) => [item.id, item]));
  const pricing: PricingLine[] = [];
  const postedLines = [...(config.postedLines ?? [])];
  // What the document used when it was posted may stay in it though it is inactive now, also at another price; so may what a note takes back of its invoice.
  const inUse = [...(config.postedLines ?? []), ...(config.takesBack ?? [])];
  const kept = { accounts: new Set(inUse.map((line) => line.accountId)), taxCodes: new Set(inUse.map((line) => line.taxCodeId)), items: new Set(config.postedLines?.map((line) => line.itemId)) };
  /** The posted line this one still is; each stands for one line only. */
  const takePostedLine = (line: any, amounts: string) => {
    const itemId = (config.supportItems && line.itemId) || null;
    const index = postedLines.findIndex((posted) => (!config.supportItems || posted.itemId === itemId) && posted.taxCodeId === line.taxCodeId
      // An item's line has the item's account, whatever the form sends.
      && (itemId !== null || posted.accountId === line[config.accountFieldOnLine]) && posted.amounts === amounts);
    return index < 0 ? undefined : postedLines.splice(index, 1)[0];
  };
  const inactive = (position: number, field: string, what: string) => new FieldInputError(`lines.${position}.${field}`, `Line ${position + 1}: ${what} is inactive. Choose another, or activate it first.`);

  const calculated = lines.map((line: any, position: number): StoredLine => {
    const quantityMicros = parseQuantityToMicros(line.quantity);
    const unitPriceMinor = parseCurrencyAmountToMinor(line.unitPrice, minorUnit, "Unit price");
    const posted = takePostedLine(line, amountsOf({ quantityMicros, unitPriceMinor, discountType: line.discountType || "none", discountValue: line.discountValue || "0" }));
    const item = config.supportItems && line.itemId ? itemById.get(line.itemId) : null;
    if (config.supportItems && line.itemId && !item) throw new Error("Cannot save document because an inventory item is missing.");
    if (item && !item.is_active && !kept.items.has(item.id)) throw inactive(position, "itemId", `item ${item.name}`);
    const accountId = posted?.accountId ?? (item && config.itemAccounts?.get(item.id)) ?? item?.account_id ?? line[config.accountFieldOnLine];
    const account = accountById.get(accountId);
    if (config.requireAccount !== false && !account && !(config.supportItems && item)) {
      // A debit note's stock line arrives on the bill's inventory account: debit notes
      // don't return stock, so that line needs another account.
      throw new FieldInputError(
        `lines.${position}.${config.accountFieldOnLine}`,
        `Line ${position + 1}: choose an ${config.accountTypeFilter === "income" ? "income " : ""}account.`,
      );
    }
    if (config.requireAccount !== false && !item && account && !account.isActive && !kept.accounts.has(accountId)) throw inactive(position, config.accountFieldOnLine, `account ${account.name}`);
    const taxCode = taxCodeById.get(line.taxCodeId);
    if (!taxCode) throw new Error("Cannot save document because a line has no tax code.");
    if (!taxCode.is_active && !kept.taxCodes.has(taxCode.id)) throw inactive(position, "taxCodeId", `tax code ${taxCode.name}`);
    if (![config.taxDirection, "both"].includes(taxCode.direction)) {
      throw new Error(`The selected tax code cannot be used for ${config.taxDirection === "sales" ? "Sales" : "Purchases"}.`);
    }
    if (!taxCode.vat_category) throw new Error("The selected tax code needs a VAT category before posting.");
    if (config.taxDirection === "sales" && isSelfAssessedVatCategory(taxCode.vat_category)) {
      throw new FieldInputError(`lines.${position}.taxCodeId`, selfAssessedOnSalesLineError(position + 1, taxCode.name));
    }

    // Price × quantity, less the line's own discount: the amount the document discount and VAT work from.
    const lineTotalMinor = multiplyMoneyByQuantity(unitPriceMinor, quantityMicros);
    const baseMinor = lineTotalMinor - calculateDiscount(lineTotalMinor, line.discountType || "none", line.discountValue || "0", minorUnit);
    // Reverse charge and (on purchases) imported goods: VAT is self-assessed,
    // so the supplier is owed the net only.
    // (Sales never get here with one: refused above.)
    const selfAssessed = config.taxDirection === "purchases" && isSelfAssessedVatCategory(taxCode.vat_category);
    pricing.push({ baseMinor, rateBasisPoints: taxCode.rate_basis_points, selfAssessed, groupKey: `${taxCode.vat_category}|${taxCode.rate_basis_points}|${selfAssessed ? "self" : "charged"}` });

    const id = randomUUID();
    return {
      id,
      itemId: config.supportItems ? line.itemId || null : null,
      description: line.description,
      ...(line.descriptionRich ? { descriptionRich: line.descriptionRich } : {}),
      quantityMicros,
      unitPriceMinor,
      discountType: line.discountType || "none",
      discountValue: line.discountValue || "0",
      salesAccountId: accountId,
      expenseAccountId: accountId,
      taxCodeId: line.taxCodeId,
      projectId: line.projectId || null,
      netAmountMinor: 0,
      taxAmountMinor: 0,
      grossAmountMinor: 0,
      documentDiscountNetMinor: 0,
      documentDiscountTaxMinor: 0,
      documentDiscountGrossMinor: 0,
      lineIndex: position,
      customFields: line.customFields,
      linePart: linePartOf(line, minorUnit),
      ...(posted || kept.accounts.has(accountId) || kept.taxCodes.has(taxCode.id) ? { kept: true } : {}),
    };
  });
  const priced = priceDocumentLines(pricing, {
    amountsIncludeTax: config.amountsIncludeTax,
    calculationVersion: config.calculationVersion ?? CURRENT_CALCULATION_VERSION,
    discount: config.documentDiscount ?? NO_DOCUMENT_DISCOUNT,
    minorUnit,
  });
  calculated.forEach((line, index) => {
    const { netAmountMinor, taxAmountMinor, grossAmountMinor, documentDiscountNetMinor, documentDiscountTaxMinor, documentDiscountGrossMinor } = priced.lines[index];
    Object.assign(line, { netAmountMinor, taxAmountMinor, grossAmountMinor, documentDiscountNetMinor, documentDiscountTaxMinor, documentDiscountGrossMinor });
  });
  return calculated;
}

/** Document totals. `subtotalMinor` is the taxable amount (after the document discount). */
export function totalsForLines(lines: StoredLine[]) {
  const subtotalMinor = addMinor(lines.map((line) => line.netAmountMinor));
  const taxMinor = addMinor(lines.map((line) => line.taxAmountMinor));
  return {
    subtotalMinor,
    taxMinor,
    totalMinor: addMinor(lines.map((line) => line.grossAmountMinor)),
    documentDiscountNetMinor: addMinor(lines.map((line) => line.documentDiscountNetMinor ?? 0)),
  };
}

/** The document discount a save asked for (validated input or a stored header). */
export function documentDiscountOf(data: { documentDiscountType?: unknown; documentDiscountValue?: unknown }): DocumentDiscount {
  return normalizeDocumentDiscount(data.documentDiscountType, data.documentDiscountValue);
}

/**
 * Header columns for the document discount. The amount is in the document's
 * price terms (what the lines' own amounts are in): exactly the net the lines
 * lost when amounts exclude tax, and the gross when they include it.
 */
export function documentDiscountHeaderValues(discount: DocumentDiscount, lines: StoredLine[], amountsIncludeTax: boolean) {
  const amount = addMinor(lines.map((line) => (amountsIncludeTax ? line.documentDiscountGrossMinor : line.documentDiscountNetMinor)));
  return {
    document_discount_type: amount > 0 ? discount.type : "none",
    document_discount_value: amount > 0 ? discount.value : "0",
    document_discount_minor: amount,
  };
}

/** Line columns for the document discount (what it took off this line). */
export const documentDiscountLineColumns = {
  document_discount_net_minor: (line: StoredLine) => line.documentDiscountNetMinor,
  document_discount_tax_minor: (line: StoredLine) => line.documentDiscountTaxMinor,
  document_discount_gross_minor: (line: StoredLine) => line.documentDiscountGrossMinor,
};

/** The same line columns, for Drizzle inserts. */
export function documentDiscountLineFields(line: StoredLine) {
  return {
    documentDiscountNetMinor: line.documentDiscountNetMinor,
    documentDiscountTaxMinor: line.documentDiscountTaxMinor,
    documentDiscountGrossMinor: line.documentDiscountGrossMinor,
  };
}

/** Writes the document discount header columns of an invoice or note (inside the save transaction). */
export function saveDocumentDiscountHeader(sqlite: any, table: "sales_invoices" | "sales_credit_notes" | "purchase_invoices" | "debit_notes", id: string, discount: DocumentDiscount, lines: StoredLine[], amountsIncludeTax: boolean) {
  const values = documentDiscountHeaderValues(discount, lines, amountsIncludeTax);
  sqlite
    .prepare(`UPDATE ${table} SET document_discount_type = ?, document_discount_value = ?, document_discount_minor = ? WHERE id = ?`)
    .run(values.document_discount_type, values.document_discount_value, values.document_discount_minor, id);
}

/** Writes a document's sections and their plain-text terms (inside the save transaction). */
export function saveDocumentSections(sqlite: any, table: "sales_invoices" | "sales_credit_notes" | "purchase_invoices" | "debit_notes", id: string, data: { contentSections?: unknown; termsSections?: unknown; terms?: string | null }) {
  const values = documentSectionColumns(data);
  sqlite.prepare(`UPDATE ${table} SET content_sections = ?, terms_sections = ?, terms = ? WHERE id = ?`).run(values.content_sections, values.terms_sections, values.terms, id);
  markDocumentImagesUsed(sqlite, values.content_sections);
}

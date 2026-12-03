import type { BaseStoredLine } from "@/modules/documents/document-types";

import { addMinor, calculateTax, multiplyMoneyByQuantity, parseQuantityToMicros, splitTaxInclusive, calculateDiscount } from "@/modules/accounting/calculations/money";
import { parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { isSelfAssessedVatCategory } from "@/modules/tax/uae-vat-config";
import { randomUUID } from "node:crypto";
import { allocateCategoryVat, type VatGroupInfo } from "@/modules/accounting/calculations/category-vat";

export type StoredLine = BaseStoredLine & {
  id: string;
  itemId?: string | null;
  description: string;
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
  lineIndex: number;
  customFields?: Record<string, string>;
};

/**
 * How VAT is rounded (owner decision D3, E-invoicing plan 5.8):
 * - 1: VAT rounded on each line and summed (documents created before v49).
 * - 2: VAT computed once per VAT category and rate on the summed amounts, then
 *      allocated to the lines (largest remainder). Required by the PINT AE rule
 *      aligned-ibrp-s-09, which per-line rounding breaks on long invoices.
 * Documents keep the version they were issued with, so they are never recomputed.
 */
export const CURRENT_CALCULATION_VERSION = 2;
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
};

/** Version to use when saving a document: drafts move to the current version; issued documents keep theirs. */
export function calculationVersionFor(current: { documentStatus: string; calculationVersion?: number | null } | null | undefined): CalculationVersion {
  if (!current || current.documentStatus === "draft" || current.documentStatus === "pending_approval") return CURRENT_CALCULATION_VERSION;
  return current.calculationVersion === 1 ? 1 : 2;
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

export function calculateLines(
  sqlite: any,
  lines: any[],
  minorUnit: number,
  config: Config
): StoredLine[] {
  const accounts = sqlite
    .prepare(`SELECT id FROM accounts WHERE type = ? AND is_active = 1`)
    .all(config.accountTypeFilter) as { id: string }[];
  const accountIds = new Set(accounts.map((account) => account.id));

  const taxCodeRows = sqlite
    .prepare("SELECT id, rate_basis_points, direction, vat_category FROM tax_codes WHERE is_active = 1")
    .all() as { id: string; rate_basis_points: number; direction: string; vat_category: string | null }[];
  const taxCodeById = new Map(taxCodeRows.map((taxCode) => [taxCode.id, taxCode]));

  const itemRows = config.supportItems
    ? (sqlite.prepare(`SELECT id, ${config.accountFieldOnLine === "salesAccountId" ? "sales_account_id" : "inventory_asset_account_id"} AS account_id FROM inventory_items WHERE is_active = 1`).all() as { id: string; account_id: string }[])
    : [];
  const itemById = new Map(itemRows.map((item) => [item.id, item]));
  const vatGroups = new Map<string, VatGroupInfo>();

  const calculated = lines.map((line: any, position: number): StoredLine => {
    const item = config.supportItems && line.itemId ? itemById.get(line.itemId) : null;
    if (config.supportItems && line.itemId && !item) {
      throw new Error("Cannot save document because an inventory item is missing or inactive.");
    }
    const accountId = item?.account_id ?? line[config.accountFieldOnLine];
    if (config.requireAccount !== false && !accountIds.has(accountId) && !(config.supportItems && item)) {
      throw new Error("Cannot save document because a line has no active account.");
    }
    const taxCode = taxCodeById.get(line.taxCodeId);
    if (!taxCode) throw new Error("Cannot save document because a line has no active tax code.");
    if (![config.taxDirection, "both"].includes(taxCode.direction)) {
      throw new Error(`The selected tax code cannot be used for ${config.taxDirection === "sales" ? "Sales" : "Purchases"}.`);
    }
    if (!taxCode.vat_category) throw new Error("The selected tax code needs a VAT category before posting.");

    const quantityMicros = parseQuantityToMicros(line.quantity);
    const unitPriceMinor = parseCurrencyAmountToMinor(line.unitPrice, minorUnit, "Unit price");
    
    // Calculate un-discounted line total based on price * qty
    const lineTotalMinor = multiplyMoneyByQuantity(unitPriceMinor, quantityMicros);
    
    // Apply discount
    const discountMinor = calculateDiscount(lineTotalMinor, line.discountType || "none", line.discountValue || "0", minorUnit);
    const discountedTotalMinor = lineTotalMinor - discountMinor;

    let netAmountMinor = 0;
    let taxAmountMinor = 0;
    let grossAmountMinor = 0;
    // Reverse charge and (on purchases) imported goods: VAT is self-assessed,
    // so the supplier is owed the net only.
    const selfAssessed = taxCode.vat_category === "reverse_charge"
      || (config.taxDirection === "purchases" && isSelfAssessedVatCategory(taxCode.vat_category));

    if (config.amountsIncludeTax) {
      // The discounted total is the GROSS amount
      grossAmountMinor = discountedTotalMinor;
      if (selfAssessed) {
        // The supplier charges no VAT under reverse charge or on imports, so the entered
        // price is the net. VAT is still self-assessed on it (VAT201 output
        // and recoverable input), exactly as on tax-exclusive documents.
        netAmountMinor = grossAmountMinor;
        taxAmountMinor = calculateTax(netAmountMinor, taxCode.rate_basis_points);
      } else {
        const split = splitTaxInclusive(grossAmountMinor, taxCode.rate_basis_points);
        netAmountMinor = split.netMinor;
        taxAmountMinor = split.taxMinor;
      }
    } else {
      // The discounted total is the NET amount
      netAmountMinor = discountedTotalMinor;
      taxAmountMinor = calculateTax(netAmountMinor, taxCode.rate_basis_points);
      grossAmountMinor = selfAssessed ? netAmountMinor : addMinor([netAmountMinor, taxAmountMinor]);
    }

    const id = randomUUID();
    vatGroups.set(id, {
      key: `${taxCode.vat_category}|${taxCode.rate_basis_points}|${selfAssessed ? "self" : "charged"}`,
      rate: taxCode.rate_basis_points,
      inclusive: config.amountsIncludeTax,
      selfAssessed,
    });
    return {
      id,
      itemId: config.supportItems ? line.itemId || null : null,
      description: line.description,
      quantityMicros,
      unitPriceMinor,
      discountType: line.discountType || "none",
      discountValue: line.discountValue || "0",
      salesAccountId: accountId,
      expenseAccountId: accountId,
      taxCodeId: line.taxCodeId,
      projectId: line.projectId || null,
      netAmountMinor,
      taxAmountMinor,
      grossAmountMinor,
      lineIndex: position,
      customFields: line.customFields,
    };
  });
  if ((config.calculationVersion ?? CURRENT_CALCULATION_VERSION) >= 2) allocateCategoryVat(calculated, (line) => vatGroups.get(line.id)!);
  return calculated;
}

export function totalsForLines(lines: StoredLine[]) {
  const subtotalMinor = addMinor(lines.map((line) => line.netAmountMinor));
  const taxMinor = addMinor(lines.map((line) => line.taxAmountMinor));
  return {
    subtotalMinor,
    taxMinor,
    totalMinor: addMinor(lines.map((line) => line.grossAmountMinor)),
  };
}


import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { calculateLines, documentDiscountOf, totalsForLines } from "@/modules/accounting/services/document-line-calculator";
import { findDocumentByReference, UNLINKABLE_ORDER_STATUSES } from "@/modules/documents/engine/document-sql";
import { plainTextToRichDoc, type RichDoc } from "@/modules/document-sections/rich-text";
import { dueDateFor, type PaymentTermRules } from "@/modules/payment-terms/terms";
import { defaultTaxCodeId, type TaxDefaults } from "@/modules/tax/default-tax-code";
import { vatRegisteredOn } from "@/modules/tax/vat-registration";
import type { BillExtraction } from "./bill-extraction";

/** Upper bound of lines on one purchase invoice (purchase-invoice-input). */
const MAX_LINES = 100;

type SupplierRow = { id: string; name: string; trn: string | null; countryCode?: string | null; paymentTermsDays?: number | null; paymentTermsId?: string | null; defaultCurrencyCode?: string | null };
type TaxRow = { id: string; rateBasisPoints: number; vatCategory: string | null; isRecoverable?: boolean };
type ItemRow = { id: string; sku: string | null; name: string };
type UnitRow = { id: string; code: string; name: string };

export type BillPrefill = {
  supplierId: string;
  /** What the bill says about its supplier when no supplier matched. */
  supplierToCreate: { name: string; trn: string; address: string; email: string; phone: string; paymentTermsDays: number | null } | null;
  supplierInvoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
  /** The due date is the one on the bill, not worked out from terms. */
  dueDatePrinted: boolean;
  currencyCode: string;
  amountsIncludeTax: boolean;
  reference: string;
  purchaseOrderId: string;
  documentDiscountType: "none" | "percentage" | "fixed";
  documentDiscountValue: string;
  notes: string;
  /** The bill's terms and conditions, one section per heading. */
  termsSections: { id: string; sourceId: null; title: string; body: RichDoc | null }[];
  lines: {
    itemId: string;
    description: string;
    quantity: string;
    unitPrice: string;
    discountType: "none" | "percentage" | "fixed";
    discountValue: string;
    expenseAccountId: string;
    taxCodeId: string;
    projectId: string;
    /** The bill's unit when it matches one of the business's units; empty uses the default unit. */
    unitId: string;
  }[];
  /** Things to check before saving, in plain words. */
  warnings: string[];
  printed: { subtotal: number | null; vat: number | null; total: number | null; currency: string | null };
  /** Our own calculation of the filled-in lines (document currency, major units); subtotal is before a whole-document discount, as bills print it. */
  calculated: { subtotal: number; vat: number; total: number } | null;
};

const digits = (value: string | null | undefined) => (value ?? "").replace(/\D/g, "");
const normalName = (value: string | null | undefined) =>
  (value ?? "")
    .toLowerCase()
    .replace(/\b(llc|l\.l\.c|fze|fzco|fz-llc|fzc|co|company|trading|est|establishment|ltd|limited|inc)\b\.?/g, " ")
    .replace(/[^a-z0-9؀-ۿ]+/g, " ")
    .trim();

/** "1", "2.", "23.)": a printed line number, not an item code. */
const LINE_NUMBER = /^\s*(?:no\.?\s*)?\d{1,4}\s*[.)\-:]*\s*\)?\s*$/i;

/** Common ways bills print a unit, mapped to the codes businesses use. */
const UNIT_SYNONYMS: Record<string, string[]> = {
  ea: ["ea", "each", "unit", "units", "u", "no", "nos", "no.", "nos.", "number", "numbers", "item", "items"],
  pcs: ["pcs", "pc", "pcs.", "piece", "pieces", "no", "nos", "nos."],
  hrs: ["hrs", "hr", "hour", "hours", "h"],
  days: ["days", "day", "d"],
  kg: ["kg", "kgs", "kilogram", "kilograms"],
  m: ["m", "mtr", "mtrs", "meter", "meters", "metre", "metres", "lm", "rm"],
  box: ["box", "boxes", "bx", "ctn", "carton", "cartons"],
  set: ["set", "sets"],
  ltr: ["ltr", "ltrs", "l", "litre", "litres", "liter", "liters"],
  ton: ["ton", "tons", "tonne", "tonnes", "mt"],
  sqm: ["sqm", "sq.m", "sq m", "m2", "m²", "square meter", "square meters", "square metre"],
};

export function matchUnit(units: UnitRow[], printed: string | null): string {
  const text = (printed ?? "").trim().toLowerCase();
  if (!text) return "";
  const exact = units.find((unit) => unit.code.toLowerCase() === text || unit.name.toLowerCase() === text);
  if (exact) return exact.id;
  for (const [code, names] of Object.entries(UNIT_SYNONYMS)) {
    if (!names.includes(text)) continue;
    const unit = units.find((entry) => entry.code.toLowerCase() === code);
    if (unit) return unit.id;
  }
  return "";
}

/** "30 days", "Net 45", "45 days from invoice" in the bill's other details. */
function paymentTermsDaysOf(extraction: BillExtraction): number | null {
  for (const field of extraction.otherFields) {
    if (!/payment|terms|credit/i.test(field.label)) continue;
    const match = /(\d{1,3})\s*(?:days?|d\b)/i.exec(field.value) ?? /net\s*(\d{1,3})/i.exec(field.value);
    if (match) return Math.min(365, Number(match[1]));
  }
  if (isIsoDate(extraction.invoiceDate) && isIsoDate(extraction.dueDate)) {
    const days = Math.round((Date.parse(extraction.dueDate) - Date.parse(extraction.invoiceDate)) / 86_400_000);
    if (days > 0 && days <= 365) return days;
  }
  return null;
}

function isIsoDate(value: string | null): value is string {
  return Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)));
}

function decimal(value: number, places: number) {
  return (Math.round(value * 10 ** places) / 10 ** places).toFixed(places);
}

export function matchSupplier(suppliers: SupplierRow[], extraction: BillExtraction) {
  const trn = digits(extraction.supplier.trn);
  if (trn.length >= 10) {
    const byTrn = suppliers.find((supplier) => digits(supplier.trn) === trn);
    if (byTrn) return byTrn;
  }
  const name = normalName(extraction.supplier.name);
  if (!name) return null;
  return suppliers.find((supplier) => normalName(supplier.name) === name) ?? null;
}

/** The tax code for a printed VAT rate: the default when its rate matches, else a code of that rate. */
function taxFor(taxes: TaxRow[], ratePercent: number | null, fallback: string): { id: string; exact: boolean } {
  if (ratePercent === null) return { id: fallback, exact: true };
  const basisPoints = Math.round(ratePercent * 100);
  const preferred = taxes.find((tax) => tax.id === fallback);
  if (basisPoints === 0) {
    const zeroRated = taxes.find((tax) => tax.vatCategory === "zero_rated");
    if (zeroRated) return { id: zeroRated.id, exact: true };
    const anyZero = taxes.find((tax) => tax.rateBasisPoints === 0 && tax.vatCategory === "out_of_scope") ?? taxes.find((tax) => tax.rateBasisPoints === 0);
    return { id: anyZero?.id ?? fallback, exact: false };
  }
  if (preferred && preferred.rateBasisPoints === basisPoints && preferred.vatCategory === "standard") return { id: preferred.id, exact: true };
  const sameRate = taxes.filter((tax) => tax.vatCategory === "standard" && tax.rateBasisPoints === basisPoints);
  const match = sameRate.find((tax) => tax.id === "tax-uae-vat-5") ?? sameRate.find((tax) => tax.isRecoverable !== false) ?? sameRate[0];
  return match ? { id: match.id, exact: true } : { id: fallback, exact: false };
}

function matchItem(items: ItemRow[], code: string | null, description: string) {
  const sku = (code ?? "").trim().toLowerCase();
  if (sku) {
    const bySku = items.find((item) => (item.sku ?? "").trim().toLowerCase() === sku);
    if (bySku) return bySku;
  }
  const name = description.trim().toLowerCase();
  return name ? items.find((item) => item.name.trim().toLowerCase() === name) ?? null : null;
}

export function buildBillPrefill(
  businessId: string,
  userId: string,
  extraction: BillExtraction,
  context: {
    today: string;
    baseCurrency: string;
    activeCurrencies: { code: string; minorUnit: number }[];
    suppliers: SupplierRow[];
    taxes: TaxRow[];
    items: ItemRow[];
    units?: UnitRow[];
    defaultExpenseAccountId: string;
    taxDefaults: TaxDefaults;
    paymentTerms: PaymentTermRules;
  },
): BillPrefill {
  const { sqlite } = getBusinessDb(businessId, userId);
  const warnings: string[] = [];
  if (extraction.documentKind !== "invoice") {
    const kind = { credit_note: "a credit note", purchase_order: "a purchase order", quote: "a quote", receipt: "a receipt", other: "not an invoice" }[extraction.documentKind];
    warnings.push(`This looks like ${kind}. Check it's a supplier's invoice before saving.`);
  }

  const supplier = matchSupplier(context.suppliers, extraction);
  const supplierToCreate = supplier || !extraction.supplier.name
    ? null
    : {
        name: extraction.supplier.name,
        trn: digits(extraction.supplier.trn).length === 15 ? digits(extraction.supplier.trn) : "",
        address: extraction.supplier.address ?? "",
        email: extraction.supplier.email ?? "",
        phone: extraction.supplier.phone ?? "",
        paymentTermsDays: paymentTermsDaysOf(extraction),
      };
  if (!supplier && !supplierToCreate) {
    warnings.push("The supplier couldn't be read. Choose one.");
  } else if (supplier && extraction.supplier.trn && supplier.trn && digits(supplier.trn) !== digits(extraction.supplier.trn)) {
    warnings.push(`The bill's TRN ${extraction.supplier.trn} differs from ${supplier.name}'s TRN ${supplier.trn}.`);
  }

  const code = (extraction.currency ?? "").toUpperCase();
  const currency = context.activeCurrencies.find((entry) => entry.code === code);
  const currencyCode = currency?.code ?? supplier?.defaultCurrencyCode ?? context.baseCurrency;
  if (code && !currency) warnings.push(`The bill is in ${code}, which isn't an active currency. Turn it on in Settings → Currencies, or check the amounts.`);
  const minorUnit = context.activeCurrencies.find((entry) => entry.code === currencyCode)?.minorUnit ?? 2;

  const invoiceDate = isIsoDate(extraction.invoiceDate) ? extraction.invoiceDate : context.today;
  if (!isIsoDate(extraction.invoiceDate)) warnings.push("The invoice date couldn't be read; today's date is filled in.");
  const printedDueDate = isIsoDate(extraction.dueDate) && extraction.dueDate >= invoiceDate ? extraction.dueDate : null;
  const dueDate = printedDueDate ?? dueDateFor(invoiceDate, supplier, context.paymentTerms);
  const registered = vatRegisteredOn(context.taxDefaults.vat, invoiceDate);
  const defaultTax = defaultTaxCodeId(context.taxDefaults, invoiceDate, supplier);
  if (!extraction.invoiceNumber) warnings.push("The supplier's invoice number couldn't be read.");

  const orderNumber = extraction.purchaseOrderNumber?.trim() ?? "";
  const purchaseOrderId = orderNumber && supplier
    ? findDocumentByReference(sqlite, orderNumber, { table: "purchase_orders", numberColumn: "order_number", partyColumn: "supplier_id", partyId: supplier.id, rootColumn: "root_order_id", excludeStatuses: { column: "status", values: UNLINKABLE_ORDER_STATUSES } }) ?? ""
    : "";
  if (orderNumber && supplier && !purchaseOrderId) warnings.push(`The bill mentions PO ${orderNumber}, which wasn't found for this supplier.`);

  let unmatchedItems = 0;
  const inexactTaxLines: number[] = [];
  const negativeLines: number[] = [];
  const unknownUnits = new Set<string>();
  const readLines = extraction.lines.filter((line) => line.description.trim() || line.unitPrice !== null || line.lineTotal !== null);
  if (readLines.length > MAX_LINES) warnings.push(`The bill has ${readLines.length} lines; a purchase invoice holds ${MAX_LINES}, so the rest were left out.`);
  const lines = readLines.slice(0, MAX_LINES).map((line, index) => {
    // Not registered: nothing can be claimed, so the printed VAT is part of the price.
    const tax = registered ? taxFor(context.taxes, line.vatRatePercent, defaultTax) : { id: defaultTax, exact: true };
    const withVat = (amount: number) => (registered || extraction.amountsIncludeTax ? amount : amount * (1 + (line.vatRatePercent ?? 0) / 100));
    if (!tax.exact) inexactTaxLines.push(index + 1);
    const itemCode = line.itemCode && !LINE_NUMBER.test(line.itemCode) ? line.itemCode : null;
    const item = matchItem(context.items, itemCode, line.description);
    const unitId = item ? "" : matchUnit(context.units ?? [], line.unit);
    if (!item && line.unit?.trim() && !unitId) unknownUnits.add(line.unit.trim());
    if (!item) unmatchedItems += 1;
    if ((line.quantity ?? 0) < 0 || (line.lineTotal ?? 0) < 0) negativeLines.push(index + 1);
    const quantity = line.quantity && line.quantity > 0 ? line.quantity : 1;
    // A line with only a total (no unit price) is one unit of that total.
    const unitPrice = withVat(line.unitPrice ?? (line.lineTotal !== null ? line.lineTotal / quantity : 0));
    const discount = line.discountPercent
      ? { discountType: "percentage" as const, discountValue: String(line.discountPercent) }
      : line.discountAmount
        ? { discountType: "fixed" as const, discountValue: decimal(withVat(line.discountAmount), minorUnit) }
        : { discountType: "none" as const, discountValue: "0" };
    const description = [itemCode && !item ? itemCode : "", line.description.replace(/\s+/g, " ").trim()].filter(Boolean).join(" · ").slice(0, 300) || "Item";
    return {
      itemId: item?.id ?? "",
      description,
      quantity: String(quantity),
      unitPrice: decimal(unitPrice, Math.max(minorUnit, 2)),
      ...discount,
      expenseAccountId: context.defaultExpenseAccountId,
      taxCodeId: tax.id,
      projectId: "",
      unitId,
    };
  });
  if (unknownUnits.size > 0) {
    warnings.push(`The bill's unit${unknownUnits.size > 1 ? "s" : ""} ${[...unknownUnits].slice(0, 5).join(", ")} ${unknownUnits.size > 1 ? "aren't" : "isn't"} in Settings → Units of measure, so the default unit is used.`);
  }
  if (lines.length === 0) {
    warnings.push("No lines could be read. Add them from the bill.");
    lines.push({ itemId: "", description: "", quantity: "1", unitPrice: "0", discountType: "none", discountValue: "0", expenseAccountId: context.defaultExpenseAccountId, taxCodeId: defaultTax, projectId: "", unitId: "" });
  }
  if (negativeLines.length > 0) {
    warnings.push(`Line${negativeLines.length > 1 ? "s" : ""} ${negativeLines.slice(0, 6).join(", ")} on the bill ${negativeLines.length > 1 ? "are" : "is"} negative (a return or credit). Record it with a debit note.`);
  }
  if (inexactTaxLines.length > 0) {
    const list = inexactTaxLines.length > 6 ? `${inexactTaxLines.slice(0, 6).join(", ")}…` : inexactTaxLines.join(", ");
    warnings.push(`No purchase tax code has the bill's VAT rate for line${inexactTaxLines.length > 1 ? "s" : ""} ${list}. Check the tax code.`);
  }
  if (unmatchedItems > 0 && context.items.length > 0) {
    warnings.push(`${unmatchedItems} of ${lines.length} lines didn't match an item and use the default expense account. Check the accounts.`);
  }

  const documentDiscount = extraction.documentDiscountPercent
    ? { documentDiscountType: "percentage" as const, documentDiscountValue: String(extraction.documentDiscountPercent) }
    : extraction.documentDiscountAmount
      ? { documentDiscountType: "fixed" as const, documentDiscountValue: decimal(extraction.documentDiscountAmount, minorUnit) }
      : { documentDiscountType: "none" as const, documentDiscountValue: "" };

  let calculated: BillPrefill["calculated"] = null;
  try {
    const config = {
      accountTypeFilter: "expense" as const,
      taxDirection: "purchases" as const,
      supportItems: true,
      accountFieldOnLine: "expenseAccountId" as const,
      amountsIncludeTax: extraction.amountsIncludeTax,
    };
    const totals = totalsForLines(calculateLines(sqlite, lines, minorUnit, { ...config, documentDiscount: documentDiscountOf(documentDiscount) }));
    const beforeDiscount = documentDiscount.documentDiscountType === "none"
      ? totals
      : totalsForLines(calculateLines(sqlite, lines, minorUnit, config));
    const major = (minor: number) => minor / 10 ** minorUnit;
    calculated = { subtotal: major(beforeDiscount.subtotalMinor), vat: major(totals.taxMinor), total: major(totals.totalMinor) };
  } catch {
    calculated = null;
  }
  const tolerance = 1 / 10 ** minorUnit + 1e-9;
  if (calculated && extraction.total !== null && Math.abs(calculated.total - extraction.total) > tolerance) {
    warnings.push(`The total here (${decimal(calculated.total, minorUnit)}) differs from the bill's total (${decimal(extraction.total, minorUnit)}). Check the lines, discounts and VAT.`);
  } else if (registered && calculated && extraction.vatTotal !== null && Math.abs(calculated.vat - extraction.vatTotal) > tolerance) {
    warnings.push(`The VAT here (${decimal(calculated.vat, minorUnit)}) differs from the bill's VAT (${decimal(extraction.vatTotal, minorUnit)}).`);
  }

  return {
    supplierId: supplier?.id ?? "",
    supplierToCreate,
    supplierInvoiceNumber: (extraction.invoiceNumber ?? "").slice(0, 100),
    invoiceDate,
    dueDate,
    dueDatePrinted: Boolean(printedDueDate),
    currencyCode,
    amountsIncludeTax: extraction.amountsIncludeTax,
    reference: orderNumber.slice(0, 100),
    purchaseOrderId,
    ...documentDiscount,
    notes: "",
    termsSections: extraction.terms
      .filter((section) => section.text.trim())
      .slice(0, 30)
      .map((section, index) => ({
        id: `bill-terms-${index + 1}`,
        sourceId: null,
        title: section.heading.trim().slice(0, 200),
        body: plainTextToRichDoc(section.text.trim().slice(0, 9_000)),
      })),
    lines,
    warnings,
    printed: { subtotal: extraction.subtotal, vat: extraction.vatTotal, total: extraction.total, currency: code || null },
    calculated,
  };
}

import type Database from "better-sqlite3";
import Decimal from "decimal.js";
import { exemptionReasons, pintVatCategory } from "@/modules/einvoicing/domain/codelists";
import { documentTypeCode, isExemptOrOutOfScope } from "@/modules/einvoicing/domain/document-type";
import { storedQuantityToDecimal } from "@/modules/einvoicing/domain/quantity";
import { parseTransactionFlags, transactionFlagString } from "@/modules/einvoicing/domain/flags";
import {
  CANONICAL_VERSION,
  type CanonicalDocument,
  type CanonicalAllowance, type CanonicalLine, type CanonicalVat,
  type CanonicalVatBreakdown,
  type CanonicalAddress,
} from "@/modules/einvoicing/domain/canonical";
import { formatMoney } from "@/core/format";
import { multiplyMoneyByQuantity } from "@/modules/accounting/calculations/money";
import { lineTitle } from "@/modules/documents/line-description";
import { linePartText } from "@/modules/documents/line-part";
import { creditReasonText } from "@/modules/sales-credit-notes/credit-reasons";
import { cleanIdentifier, cleanMultilineText, cleanText, truncateText } from "@/modules/einvoicing/domain/text";
import type { EInvoiceSettings } from "@/modules/einvoicing/settings-service";
import { printedBankDetails } from "@/modules/document-templates/bank-details";
import type { VatCategory } from "@/modules/tax/uae-vat-config";
import { aedLineAmounts } from "./aed-lines";
import { readBuyerParty, readSellerParty } from "./parties";

export type EInvoiceSourceType = "sales_invoice" | "sales_credit_note";

/** Facts about the source that decide applicability but are not part of the snapshot. */
export type BuildContext = {
  sellerVatRegistered: boolean;
  /** App VAT categories on the lines (to spot reverse charge / import). */
  lineVatCategories: (VatCategory | null)[];
  documentStatus: string;
  taxDate: string;
  calculationVersion: number;
  /** Stored header totals, for the consistency check. */
  storedTotals: { subtotalMinor: number; taxMinor: number; totalMinor: number };
  transactionFlagsJson: string | null;
  /** The draft reference the document had before posting (D1); never the fiscal number. */
  draftNumber: string | null;
  /** Credit notes: e-invoice status of the corrected invoice (null when it has none). */
  precedingEInvoiceStatus: string | null;
  /** The customer is in the seller's own Tax Group: no e-invoice (MD 269 of 2026). */
  buyerSameTaxGroup: boolean;
};

type HeaderRow = {
  id: string; number: string; customer_id: string; issue_date: string; tax_date: string; due_date: string | null;
  reference: string | null; currency_code: string; exchange_rate_to_base: string; document_status: string;
  subtotal_minor: number; tax_minor: number; total_minor: number; amounts_include_tax: number; calculation_version: number;
  terms: string | null; einvoice_transaction_flags_json: string | null; draft_number: string | null;
  /** The name the paper prints: the one it was posted with. */
  seller_legal_name: string | null;
  payment_means_code?: string | null; payment_bank_account_id?: string | null; subject?: string | null;
  einvoice_reason_code?: string | null; reason?: string | null; source_invoice_id?: string | null;
  base_subtotal_minor: number; base_tax_minor: number; base_total_minor: number; sales_order_id?: string | null;
  /** Decimals of the document currency (currencies.minor_unit) and the business's base currency. */
  minor_unit: number | null; base_currency_code: string | null;
};

type LineRow = {
  id: string; position: number; description: string; quantity_micros: number; unit_price_minor: number;
  /** What part of the agreement an invoice line is (line-part.ts). */
  partQuantityMicros: number | null; partUnitPriceMinor: number | null; alreadyInvoicedMinor: number;
  net_amount_minor: number; tax_amount_minor: number; gross_amount_minor: number;
  /** What the discount on the total took off the line (v59). */
  document_discount_net_minor: number; document_discount_tax_minor: number; document_discount_gross_minor: number;
  item_id: string | null; item_name: string | null; item_sku: string | null; item_type: string | null; hs_code: string | null; service_accounting_code: string | null;
  unit_code: string | null; unit_name: string | null; unece_code: string | null;
  tax_code_id: string | null; tax_code_name: string | null; vat_category: VatCategory | null; rate_basis_points: number; exemption_reason_code: string | null; is_export: number | null;
};

const AED_DECIMALS = 2;
/** A stored amount (minor units) as a decimal string with the currency's own decimals. */
const amountOf = (decimals: number) => (minor: number | Decimal) => new Decimal(minor).div(new Decimal(10).pow(decimals)).toFixed(decimals);
const aed = amountOf(AED_DECIMALS);
const half = (value: Decimal) => value.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
/** BTAE-04 takes at most 6 decimals (ibr-002-ae); the stored rate has up to 12. */
const RATE_DECIMALS = 6;

function readHeader(sqlite: Database.Database, sourceType: EInvoiceSourceType, sourceId: string): HeaderRow | undefined {
  if (sourceType === "sales_invoice") {
    return sqlite.prepare(`
      SELECT id, invoice_number AS number, customer_id, invoice_date AS issue_date, tax_date, due_date, reference, currency_code,
        exchange_rate_to_base, document_status, subtotal_minor, tax_minor, total_minor, amounts_include_tax, calculation_version,
        terms, einvoice_transaction_flags_json, payment_means_code, payment_bank_account_id, subject, draft_number,
        base_subtotal_minor, base_tax_minor, base_total_minor, sales_order_id, seller_legal_name,
        (SELECT minor_unit FROM currencies WHERE code = sales_invoices.currency_code) AS minor_unit,
        (SELECT base_currency_code FROM business_currency_settings WHERE id = 'default') AS base_currency_code
      FROM sales_invoices WHERE id = ?
    `).get(sourceId) as HeaderRow | undefined;
  }
  return sqlite.prepare(`
    SELECT id, credit_note_number AS number, customer_id, date AS issue_date, tax_date, NULL AS due_date, reference, currency_code,
      exchange_rate_to_base, document_status, subtotal_minor, tax_minor, total_minor, amounts_include_tax, calculation_version,
      terms, einvoice_transaction_flags_json, einvoice_reason_code, reason, source_invoice_id, draft_number,
      base_subtotal_minor, base_tax_minor, base_total_minor, seller_legal_name,
      (SELECT minor_unit FROM currencies WHERE code = sales_credit_notes.currency_code) AS minor_unit,
      (SELECT base_currency_code FROM business_currency_settings WHERE id = 'default') AS base_currency_code
    FROM sales_credit_notes WHERE id = ?
  `).get(sourceId) as HeaderRow | undefined;
}

function readLines(sqlite: Database.Database, sourceType: EInvoiceSourceType, sourceId: string): LineRow[] {
  const table = sourceType === "sales_invoice" ? "sales_invoice_lines" : "sales_credit_note_lines";
  const parent = sourceType === "sales_invoice" ? "invoice_id" : "credit_note_id";
  return sqlite.prepare(`
    SELECT l.id, l.position, l.description, l.quantity_micros, l.unit_price_minor, l.net_amount_minor, l.tax_amount_minor,
      l.gross_amount_minor, l.document_discount_net_minor, l.document_discount_tax_minor, l.document_discount_gross_minor, l.item_id, i.name AS item_name, i.sku AS item_sku, i.item_type, i.hs_code, i.service_accounting_code,
      u.code AS unit_code, u.name AS unit_name, u.unece_code,
      ${sourceType === "sales_invoice" ? "l.part_quantity_micros AS partQuantityMicros, l.part_unit_price_minor AS partUnitPriceMinor, l.already_invoiced_minor AS alreadyInvoicedMinor" : "NULL AS partQuantityMicros, NULL AS partUnitPriceMinor, 0 AS alreadyInvoicedMinor"},
      t.id AS tax_code_id, t.name AS tax_code_name, t.vat_category, t.rate_basis_points, t.exemption_reason_code, t.is_export
    FROM ${table} l
    LEFT JOIN inventory_items i ON i.id = l.item_id
    LEFT JOIN units_of_measure u ON u.id = COALESCE(l.unit_id, (SELECT id FROM units_of_measure WHERE is_default = 1))
    LEFT JOIN tax_codes t ON t.id = l.tax_code_id
    WHERE l.${parent} = ?
    ORDER BY l.position, l.id
  `).all(sourceId) as LineRow[];
}

/**
 * IBT-146/148/136 for a stored line. Line discounts become a line allowance
 * (reason 95) so that quantity × net price − allowance = line net (ibr-147-ae).
 * Tax-inclusive lines are emitted tax exclusive: the discount is converted at
 * the line's rate and the net price is derived with 12 decimals. Both rules
 * passed the official Schematron in the Phase 0 spike (250 invoices).
 */
export function linePricing(
  line: Pick<LineRow, "quantity_micros" | "unit_price_minor" | "net_amount_minor" | "gross_amount_minor" | "rate_basis_points">,
  amountsIncludeTax: boolean,
  /** Decimals of the document currency (2 for AED). */
  decimals = AED_DECIMALS,
) {
  const amount = amountOf(decimals);
  const quantity = new Decimal(line.quantity_micros).div(10_000);
  const listTotal = half(new Decimal(line.unit_price_minor).mul(quantity));
  const undiscounted = amountsIncludeTax ? line.gross_amount_minor : line.net_amount_minor;
  const discount = Decimal.max(0, listTotal.minus(undiscounted));
  const allowanceMinor = amountsIncludeTax
    ? half(discount.mul(10_000).div(10_000 + (line.rate_basis_points ?? 0)))
    : discount;
  let netPrice: string;
  if (!amountsIncludeTax) netPrice = amount(line.unit_price_minor);
  else if (quantity.isZero()) netPrice = "0";
  else netPrice = new Decimal(line.net_amount_minor).plus(allowanceMinor).div(new Decimal(10).pow(decimals)).div(quantity).toDecimalPlaces(12, Decimal.ROUND_HALF_UP).toString();
  return { netPrice, allowanceMinor: allowanceMinor.toNumber() };
}

/** IBT-153: the item's name, else the first line of the description (at most 200 characters). */
function itemName(line: Pick<LineRow, "description" | "item_name">) {
  // Cleaned line by line: one that holds only invisible characters is no name.
  const lines = (line.description ?? "").split(/\r?\n/).map((part) => cleanText(lineTitle(part)));
  return truncateText(cleanText(line.item_name) ?? lines.find(Boolean) ?? "", 200);
}

/**
 * A seller that is not VAT registered charges no VAT: its lines are out of
 * scope (O), or exempt where the tax code says so (ibr-122-ae; MoF Guidelines
 * V2.1 §18.1.1), whatever rate the tax code carries.
 */
function vatOf(line: Pick<LineRow, "vat_category" | "rate_basis_points" | "exemption_reason_code">, sellerVatRegistered: boolean) {
  const own = pintVatCategory(line.vat_category);
  const category = (sellerVatRegistered || own === "E" ? own : "O") ?? "O";
  const rated = !isExemptOrOutOfScope(category);
  const exemptionReasonCode = category === "E" ? cleanIdentifier(line.exemption_reason_code) : null;
  return {
    category,
    rate: rated ? new Decimal(line.rate_basis_points ?? 0).div(100).toFixed(2) : null,
    exemptionReasonCode,
    exemptionReason: exemptionReasonCode ? exemptionReasons.name(exemptionReasonCode) : null,
  } as const;
}

type LineFactsRow = Pick<LineRow, "description" | "item_id" | "item_name" | "item_sku" | "item_type" | "hs_code" | "service_accounting_code" | "unit_code" | "unit_name" | "unece_code" | "tax_code_id" | "tax_code_name" | "vat_category" | "rate_basis_points" | "exemption_reason_code">;

/** UN/ECE "one": what a unit without a code of its own is sent as. */
const UNIT_ONE = "C62";

/** The unit, item and VAT facts of a line: what the readiness rules read (lineIssues). */
function lineFacts(row: LineFactsRow, sellerVatRegistered: boolean): Pick<CanonicalLine, "unitCode" | "unitLabel" | "item" | "vat" | "taxCode"> {
  const itemType = row.item_id && (row.item_type === "G" || row.item_type === "S" || row.item_type === "B") ? row.item_type : null;
  return {
    unitCode: cleanIdentifier(row.unece_code) ?? UNIT_ONE,
    unitLabel: cleanText(row.unit_code) ?? cleanText(row.unit_name),
    item: {
      name: itemName(row),
      description: cleanMultilineText(row.description) ?? "",
      sellerItemId: cleanText(row.item_sku),
      type: itemType,
      hsCode: itemType === "G" || itemType === "B" ? cleanIdentifier(row.hs_code) : null,
      serviceAccountingCode: itemType === "S" || itemType === "B" ? cleanIdentifier(row.service_accounting_code) : null,
      itemId: row.item_id,
    },
    vat: vatOf(row, sellerVatRegistered),
    taxCode: row.tax_code_id ? { id: row.tax_code_id, name: cleanText(row.tax_code_name) ?? "" } : null,
  };
}

/**
 * The same facts for the lines of an invoice that is still being typed (not
 * stored yet), read from the item and tax code each line names. The unit is
 * the default unit, as for a stored line without one. Used by the draft hint.
 */
export function draftLineFacts(
  sqlite: Database.Database,
  lines: readonly { itemId?: string | null; taxCodeId?: string | null; description?: string | null }[],
  sellerVatRegistered: boolean,
) {
  const item = sqlite.prepare("SELECT id AS item_id, name AS item_name, sku AS item_sku, item_type, hs_code, service_accounting_code FROM inventory_items WHERE id = ?");
  const taxCode = sqlite.prepare("SELECT id AS tax_code_id, name AS tax_code_name, vat_category, rate_basis_points, exemption_reason_code, is_export FROM tax_codes WHERE id = ?");
  const unit = sqlite.prepare("SELECT code AS unit_code, name AS unit_name, unece_code FROM units_of_measure WHERE is_default = 1").get() as Pick<LineRow, "unit_code" | "unit_name" | "unece_code"> | undefined;
  return lines.map((line, index) => {
    const itemRow = line.itemId ? item.get(line.itemId) as Partial<LineFactsRow> | undefined : undefined;
    const taxRow = line.taxCodeId ? taxCode.get(line.taxCodeId) as (Partial<LineFactsRow> & { is_export: number | null }) | undefined : undefined;
    const row: LineFactsRow = {
      description: line.description ?? "", item_id: null, item_name: null, item_sku: null, item_type: null, hs_code: null, service_accounting_code: null,
      unit_code: unit?.unit_code ?? null, unit_name: unit?.unit_name ?? null, unece_code: unit?.unece_code ?? null,
      tax_code_id: null, tax_code_name: null, vat_category: null, rate_basis_points: 0, exemption_reason_code: null, ...itemRow, ...taxRow,
    };
    return { id: String(index + 1), ...lineFacts(row, sellerVatRegistered), isExport: Boolean(taxRow?.is_export), vatCategory: row.vat_category };
  });
}

/**
 * Builds the canonical snapshot of a posted sales invoice or credit note from
 * the document and the master data as they are now. Runs inside the posting
 * transaction; the XML is generated from the result, never from live data.
 */
export function buildCanonicalDocument(
  sqlite: Database.Database,
  input: {
    sourceType: EInvoiceSourceType; sourceId: string; uuid: string; settings: EInvoiceSettings; now?: Date;
    /** For a business whose profile has no name of its own (readSellerParty). */
    businessName?: string | null;
    /** The customer as the document prints him, when he has other details now (`buyer-details.ts`): paper and e-invoice name the same one. */
    paper?: { legalName: string; trn: string; /** Null: his present one. */ address: CanonicalAddress | null } | null;
  },
): { document: CanonicalDocument; context: BuildContext } {
  const header = readHeader(sqlite, input.sourceType, input.sourceId);
  if (!header) throw new Error("Source document not found.");
  const rows = readLines(sqlite, input.sourceType, input.sourceId);
  const taxDate = header.tax_date || header.issue_date;
  // The seller is VAT registered or not as on the date of the supply: the document's tax date, and for
  // a credit note that of the invoice it corrects (it adjusts the VAT of that supply, registered or not).
  const corrected = input.sourceType === "sales_credit_note" && header.source_invoice_id
    ? sqlite.prepare("SELECT COALESCE(NULLIF(tax_date, ''), invoice_date) AS date FROM sales_invoices WHERE id = ?").get(header.source_invoice_id) as { date: string } | undefined
    : undefined;
  const { vatRegistered, ...seller } = readSellerParty(sqlite, input.settings, corrected?.date ?? taxDate, input.businessName);
  // The paper keeps the name the business had when it was posted; the e-invoice says the same one.
  if (header.document_status === "posted") seller.legalName = cleanText(header.seller_legal_name) ?? seller.legalName;
  // BTAE-02: the document is an export when one of its lines carries a tax code ticked "Export"
  // (MoF Guidelines V2.1 §18.2.2: the supply decides, never the buyer's country alone). The flags are
  // independent indicators, so one export line is enough (§18.3.2).
  const flags = parseTransactionFlags(header.einvoice_transaction_flags_json);
  if (rows.some((row) => Boolean(row.is_export))) flags.export = true;
  const buyerWithReference = readBuyerParty(sqlite, header.customer_id, { export: flags.export, paper: input.paper });
  if (!buyerWithReference) throw new Error("Customer not found.");
  const { buyerReference, sameTaxGroup, ...buyer } = buyerWithReference;
  if (input.paper?.address) buyer.address = input.paper.address;
  const amountsIncludeTax = Boolean(header.amounts_include_tax);
  const isInvoice = input.sourceType === "sales_invoice";
  const decimals = header.minor_unit ?? AED_DECIMALS;
  const amount = amountOf(decimals);
  const foreign = header.currency_code !== "AED";
  // AED amounts exist only where the books are kept in AED.
  const booksInAed = (header.base_currency_code ?? "AED") === "AED";

  // Lines are emitted before the discount on the total, which becomes one
  // document level allowance per VAT category (IBG-20), so that line nets −
  // allowances = taxable amounts (ibr-co-13) and the line pricing rules still hold.
  const beforeDiscount = (row: LineRow) => ({
    net: row.net_amount_minor + (row.document_discount_net_minor ?? 0),
    tax: row.tax_amount_minor + (row.document_discount_tax_minor ?? 0),
    gross: row.gross_amount_minor + (row.document_discount_gross_minor ?? 0),
  });
  const aedLines = foreign && booksInAed ? aedLineAmounts(header, rows, decimals) : null;
  const lines: CanonicalLine[] = rows.map((row, index) => {
    const facts = lineFacts(row, vatRegistered);
    const before = beforeDiscount(row);
    const { netPrice, allowanceMinor } = linePricing({ ...row, net_amount_minor: before.net, gross_amount_minor: before.gross }, amountsIncludeTax, decimals);
    const part = linePartText({ quantityMicros: row.quantity_micros, unitPriceMinor: row.unit_price_minor, partQuantityMicros: row.partQuantityMicros, partUnitPriceMinor: row.partUnitPriceMinor }, (minor) => formatMoney(minor, header.currency_code, decimals).replace(/\u00a0/g, " "));
    const discountMinor = multiplyMoneyByQuantity(row.unit_price_minor, row.quantity_micros) - (amountsIncludeTax ? before.gross : before.net);
    const inAed = aedLines?.[index] ?? (foreign ? { net: 0, tax: 0 } : before);
    return {
      id: String(index + 1),
      sourceLineId: row.id,
      quantity: storedQuantityToDecimal(row.quantity_micros),
      unitCode: facts.unitCode,
      unitLabel: facts.unitLabel,
      netAmount: amount(before.net),
      netPrice,
      grossPrice: netPrice,
      baseQuantity: "1",
      allowance: allowanceMinor > 0 ? { amount: amount(allowanceMinor), reasonCode: "95", reason: !row.alreadyInvoicedMinor ? "Discount" : discountMinor > row.alreadyInvoicedMinor ? "Discount and already invoiced" : "Already invoiced" } : null,
      // The paper says the same under the description.
      item: part ? { ...facts.item, description: cleanMultilineText(`${row.description}\n${part}`) ?? "" } : facts.item,
      vat: facts.vat,
      taxCode: facts.taxCode,
      lineVatAed: aed(inAed.tax),
      lineAmountAed: aed(inAed.net + inAed.tax),
    };
  });

  // One VAT breakdown per category and rate (IBG-23).
  const groups = new Map<string, CanonicalVatBreakdown & { taxableMinor: number; taxMinor: number }>();
  rows.forEach((row, index) => {
    const vat = lines[index].vat;
    const key = `${vat.category}|${vat.rate ?? ""}`;
    const group = groups.get(key) ?? { ...vat, taxableAmount: "0.00", taxAmount: "0.00", taxableMinor: 0, taxMinor: 0 };
    group.taxableMinor += row.net_amount_minor;
    group.taxMinor += row.tax_amount_minor;
    groups.set(key, group);
  });
  const vatBreakdown = [...groups.values()].map(({ taxableMinor, taxMinor, ...group }) => ({
    ...group,
    taxableAmount: amount(taxableMinor),
    taxAmount: amount(taxMinor),
  }));

  // The discount on the total, per VAT category (same grouping as the breakdown).
  const allowanceGroups = new Map<string, { vat: CanonicalVat; minor: number }>();
  rows.forEach((row, index) => {
    const discountMinor = row.document_discount_net_minor ?? 0;
    if (!discountMinor) return;
    const vat = lines[index].vat;
    const key = `${vat.category}|${vat.rate ?? ""}`;
    const group = allowanceGroups.get(key) ?? { vat, minor: 0 };
    group.minor += discountMinor;
    allowanceGroups.set(key, group);
  });
  const allowances: CanonicalAllowance[] = [...allowanceGroups.values()]
    .filter((group) => group.minor > 0)
    .map((group) => ({ amount: amount(group.minor), reasonCode: "95", reason: "Discount", vat: group.vat }));
  const allowanceMinor = [...allowanceGroups.values()].reduce((sum, group) => sum + group.minor, 0);
  const lineExtensionMinor = rows.reduce((sum, row) => sum + beforeDiscount(row).net, 0);

  const netMinor = rows.reduce((sum, row) => sum + row.net_amount_minor, 0);
  const taxMinor = rows.reduce((sum, row) => sum + row.tax_amount_minor, 0);
  const typeCode = documentTypeCode(isInvoice ? "invoice" : "credit_note", lines.map((line) => line.vat.category));

  let payment: CanonicalDocument["payment"] = null;
  if (isInvoice) {
    const meansCode = cleanIdentifier(header.payment_means_code) ?? cleanIdentifier(input.settings.defaultPaymentMeansCode);
    if (meansCode) {
      // The bank account the PDF prints (Banking → Accounts, v68): the invoice's
      // payment account, else the e-invoicing default, else the main bank
      // account; the account holder is the seller's legal name. IBT-084 is the
      // payee account for credit transfers (ibr-192-ae).
      const bank = meansCode === "30" ? printedBankDetails(sqlite, "sales-invoice", header.id, seller.legalName) : undefined;
      const iban = bank?.iban?.replace(/\s+/g, "") || null;
      payment = {
        meansCode,
        accountId: iban,
        accountName: iban ? seller.legalName || null : null,
        financialInstitutionId: iban ? cleanIdentifier(bank?.swiftBic) : null,
      };
    }
  }

  let creditNote: CanonicalDocument["creditNote"] = null;
  if (!isInvoice) {
    const preceding = header.source_invoice_id
      ? sqlite.prepare("SELECT id, invoice_number, invoice_date FROM sales_invoices WHERE id = ?").get(header.source_invoice_id) as { id: string; invoice_number: string; invoice_date: string } | undefined
      : undefined;
    const reasonCode = cleanIdentifier(header.einvoice_reason_code);
    creditNote = {
      reasonCode,
      reasonText: cleanText(creditReasonText({ reason: header.reason, code: reasonCode })),
      // A volume discount (VD) spans invoices: the preceding invoice MUST NOT be given (ibr-055-ae).
      precedingInvoice: preceding && reasonCode !== "VD" ? { id: preceding.id, number: preceding.invoice_number, issueDate: preceding.invoice_date } : null,
    };
  }

  // A later part invoice of a sales order names the posted invoices issued before it for the same
  // order (MoF Guidelines V2.1 §12.2 note 9 and §17.1: the final invoice references the earlier ones),
  // except those voided or credited in full.
  const precedingInvoices = isInvoice && header.sales_order_id
    ? (sqlite.prepare(`
        SELECT id, invoice_number AS number, invoice_date AS issueDate FROM sales_invoices
        WHERE sales_order_id = ? AND id <> ? AND document_status = 'posted'
          -- An invoice cancelled in full by its credit notes is no longer part of what the order was billed.
          AND NOT (total_minor > 0 AND total_minor <= COALESCE((SELECT SUM(n.total_minor) FROM sales_credit_notes n WHERE n.source_invoice_id = sales_invoices.id AND n.document_status = 'posted'), 0))
          AND (invoice_date < ? OR (invoice_date = ? AND (COALESCE(posted_at, created_at), rowid) < (SELECT COALESCE(own.posted_at, own.created_at), own.rowid FROM sales_invoices own WHERE own.id = ?)))
        ORDER BY invoice_date, COALESCE(posted_at, created_at), rowid
      `).all(header.sales_order_id, header.id, header.issue_date, header.issue_date, header.id) as { id: string; number: string; issueDate: string }[])
        .map((row) => ({ id: row.id, number: cleanIdentifier(row.number) ?? "", issueDate: row.issueDate }))
        .filter((row) => row.number)
    : [];

  // BTAE-04, IBT-111 and the AED total: the rate rounded to 6 decimals (ibr-002-ae) and the amounts the ledger posted.
  const fx: CanonicalDocument["fx"] = foreign && booksInAed
    ? {
        rate: new Decimal(header.exchange_rate_to_base || "0").toDecimalPlaces(RATE_DECIMALS, Decimal.ROUND_HALF_UP).toString(),
        taxAmountAed: aed(header.base_tax_minor),
        totalAmountAed: aed(header.base_total_minor),
      }
    : null;

  const document: CanonicalDocument = {
    canonicalVersion: CANONICAL_VERSION,
    specificationVersion: input.settings.specificationVersion,
    documentKind: isInvoice ? "invoice" : "credit_note",
    typeCode,
    number: cleanIdentifier(header.number) ?? "",
    uuid: input.uuid,
    issueDate: header.issue_date,
    vatPointDate: isInvoice && header.tax_date && header.tax_date < header.issue_date ? header.tax_date : null,
    dueDate: isInvoice ? header.due_date : null,
    currency: header.currency_code,
    taxCurrency: "AED",
    fx,
    transactionFlags: transactionFlagString(flags),
    ...(vatRegistered ? {} : { sellerVatRegistered: false }),
    // IBG-15: where an export is delivered, the customer's address (ibr-152-ae).
    ...(flags.export ? { delivery: buyer.address } : {}),
    ...(precedingInvoices.length ? { precedingInvoices } : {}),
    buyerReference,
    orderReference: cleanText(header.reference),
    // IBT-022 (at most one note, ibr-sr-51): the invoice subject, or the credit note's reason text.
    note: isInvoice ? cleanText(header.subject) : creditNote?.reasonText ?? null,
    seller,
    buyer,
    payment,
    paymentTerms: cleanMultilineText(header.terms),
    creditNote,
    vatBreakdown,
    ...(allowances.length ? { allowances } : {}),
    totals: {
      lineExtension: amount(lineExtensionMinor),
      ...(allowanceMinor ? { allowanceTotal: amount(allowanceMinor) } : {}),
      taxExclusive: amount(netMinor),
      tax: amount(taxMinor),
      taxInclusive: amount(netMinor + taxMinor),
      payable: amount(netMinor + taxMinor),
    },
    lines,
    source: {
      type: input.sourceType,
      id: input.sourceId,
      calculationVersion: header.calculation_version,
      amountsIncludeTax,
      builtAt: (input.now ?? new Date()).toISOString(),
    },
  };
  return {
    document,
    context: {
      sellerVatRegistered: vatRegistered,
      lineVatCategories: rows.map((row) => row.vat_category),
      documentStatus: header.document_status,
      taxDate,
      calculationVersion: header.calculation_version,
      storedTotals: { subtotalMinor: header.subtotal_minor, taxMinor: header.tax_minor, totalMinor: header.total_minor },
      transactionFlagsJson: JSON.stringify(flags),
      draftNumber: cleanIdentifier(header.draft_number),
      precedingEInvoiceStatus: !isInvoice && header.source_invoice_id
        ? (sqlite.prepare("SELECT status FROM einvoice_documents WHERE source_type = 'sales_invoice' AND source_id = ?").get(header.source_invoice_id) as { status: string } | undefined)?.status ?? null
        : null,
      buyerSameTaxGroup: sameTaxGroup,
    },
  };
}

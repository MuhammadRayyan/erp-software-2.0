import type Database from "better-sqlite3";
import Decimal from "decimal.js";
import { exemptionReasons, pintVatCategory } from "@/modules/einvoicing/domain/codelists";
import { storedQuantityToDecimal } from "@/modules/einvoicing/domain/quantity";
import { parseTransactionFlags, transactionFlagString } from "@/modules/einvoicing/domain/flags";
import {
  CANONICAL_VERSION,
  type CanonicalDocument,
  type CanonicalAllowance, type CanonicalLine, type CanonicalVat,
  type CanonicalVatBreakdown,
  type DocumentTypeCode,
} from "@/modules/einvoicing/domain/canonical";
import { cleanIdentifier, cleanMultilineText, cleanText, truncateText } from "@/modules/einvoicing/domain/text";
import type { EInvoiceSettings } from "@/modules/einvoicing/settings-service";
import { printedBankDetails } from "@/modules/document-templates/bank-details";
import type { VatCategory } from "@/modules/tax/uae-vat-config";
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
};

type HeaderRow = {
  id: string; number: string; customer_id: string; issue_date: string; tax_date: string; due_date: string | null;
  reference: string | null; currency_code: string; exchange_rate_to_base: string; document_status: string;
  subtotal_minor: number; tax_minor: number; total_minor: number; amounts_include_tax: number; calculation_version: number;
  terms: string | null; einvoice_transaction_flags_json: string | null; draft_number: string | null;
  payment_means_code?: string | null; payment_bank_account_id?: string | null; subject?: string | null;
  einvoice_reason_code?: string | null; reason?: string | null; source_invoice_id?: string | null;
};

type LineRow = {
  id: string; position: number; description: string; quantity_micros: number; unit_price_minor: number;
  net_amount_minor: number; tax_amount_minor: number; gross_amount_minor: number;
  /** What the discount on the total took off the line (v59). */
  document_discount_net_minor: number; document_discount_tax_minor: number; document_discount_gross_minor: number;
  item_id: string | null; item_name: string | null; item_sku: string | null; item_type: string | null; hs_code: string | null; service_accounting_code: string | null;
  unit_code: string | null; unit_name: string | null; unece_code: string | null;
  vat_category: VatCategory | null; rate_basis_points: number; exemption_reason_code: string | null;
};

const AED_MINOR = 100;
const amount = (minor: number | Decimal) => new Decimal(minor).div(AED_MINOR).toFixed(2);
const half = (value: Decimal) => value.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);

function readHeader(sqlite: Database.Database, sourceType: EInvoiceSourceType, sourceId: string): HeaderRow | undefined {
  if (sourceType === "sales_invoice") {
    return sqlite.prepare(`
      SELECT id, invoice_number AS number, customer_id, invoice_date AS issue_date, tax_date, due_date, reference, currency_code,
        exchange_rate_to_base, document_status, subtotal_minor, tax_minor, total_minor, amounts_include_tax, calculation_version,
        terms, einvoice_transaction_flags_json, payment_means_code, payment_bank_account_id, subject, draft_number
      FROM sales_invoices WHERE id = ?
    `).get(sourceId) as HeaderRow | undefined;
  }
  return sqlite.prepare(`
    SELECT id, credit_note_number AS number, customer_id, date AS issue_date, tax_date, NULL AS due_date, reference, currency_code,
      exchange_rate_to_base, document_status, subtotal_minor, tax_minor, total_minor, amounts_include_tax, calculation_version,
      terms, einvoice_transaction_flags_json, einvoice_reason_code, reason, source_invoice_id, draft_number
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
      t.vat_category, t.rate_basis_points, t.exemption_reason_code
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
export function linePricing(line: Pick<LineRow, "quantity_micros" | "unit_price_minor" | "net_amount_minor" | "gross_amount_minor" | "rate_basis_points">, amountsIncludeTax: boolean) {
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
  else netPrice = new Decimal(line.net_amount_minor).plus(allowanceMinor).div(AED_MINOR).div(quantity).toDecimalPlaces(12, Decimal.ROUND_HALF_UP).toString();
  return { netPrice, allowanceMinor: allowanceMinor.toNumber() };
}

/** IBT-153: the item's name, else the first non-blank line of the description (at most 200 characters). */
function itemName(line: LineRow) {
  const firstLine = (line.description ?? "").split(/\r?\n/).map((part) => cleanText(part)).find(Boolean);
  return truncateText(cleanText(line.item_name) ?? firstLine ?? "", 200);
}

function vatOf(line: LineRow) {
  const category = pintVatCategory(line.vat_category);
  const rated = category === "S" || category === "Z" || category === "AE";
  const exemptionReasonCode = category === "E" ? cleanIdentifier(line.exemption_reason_code) : null;
  return {
    category: category ?? "O",
    rate: rated ? new Decimal(line.rate_basis_points ?? 0).div(100).toFixed(2) : null,
    exemptionReasonCode,
    exemptionReason: exemptionReasonCode ? exemptionReasons.name(exemptionReasonCode) : null,
  } as const;
}

/**
 * Builds the canonical snapshot of a posted sales invoice or credit note from
 * the document and the master data as they are now. Runs inside the posting
 * transaction; the XML is generated from the result, never from live data.
 */
export function buildCanonicalDocument(
  sqlite: Database.Database,
  input: { sourceType: EInvoiceSourceType; sourceId: string; uuid: string; settings: EInvoiceSettings; now?: Date },
): { document: CanonicalDocument; context: BuildContext } {
  const header = readHeader(sqlite, input.sourceType, input.sourceId);
  if (!header) throw new Error("Source document not found.");
  const rows = readLines(sqlite, input.sourceType, input.sourceId);
  const { vatRegistered, ...seller } = readSellerParty(sqlite, input.settings);
  const buyerWithReference = readBuyerParty(sqlite, header.customer_id);
  if (!buyerWithReference) throw new Error("Customer not found.");
  const { buyerReference, ...buyer } = buyerWithReference;
  const amountsIncludeTax = Boolean(header.amounts_include_tax);
  const isInvoice = input.sourceType === "sales_invoice";

  // Lines are emitted before the discount on the total, which becomes one
  // document level allowance per VAT category (IBG-20), so that line nets −
  // allowances = taxable amounts (ibr-co-13) and the line pricing rules still hold.
  const beforeDiscount = (row: LineRow) => ({
    net: row.net_amount_minor + (row.document_discount_net_minor ?? 0),
    tax: row.tax_amount_minor + (row.document_discount_tax_minor ?? 0),
    gross: row.gross_amount_minor + (row.document_discount_gross_minor ?? 0),
  });
  const lines: CanonicalLine[] = rows.map((row, index) => {
    const vat = vatOf(row);
    const before = beforeDiscount(row);
    const { netPrice, allowanceMinor } = linePricing({ ...row, net_amount_minor: before.net, gross_amount_minor: before.gross }, amountsIncludeTax);
    const itemType = row.item_id && (row.item_type === "G" || row.item_type === "S" || row.item_type === "B") ? row.item_type : null;
    return {
      id: String(index + 1),
      sourceLineId: row.id,
      quantity: storedQuantityToDecimal(row.quantity_micros),
      unitCode: cleanIdentifier(row.unece_code),
      unitLabel: cleanText(row.unit_code) ?? cleanText(row.unit_name),
      netAmount: amount(before.net),
      netPrice,
      grossPrice: netPrice,
      baseQuantity: "1",
      allowance: allowanceMinor > 0 ? { amount: amount(allowanceMinor), reasonCode: "95", reason: "Discount" } : null,
      item: {
        name: itemName(row),
        description: cleanMultilineText(row.description) ?? "",
        sellerItemId: cleanText(row.item_sku),
        type: itemType,
        hsCode: itemType === "G" || itemType === "B" ? cleanIdentifier(row.hs_code) : null,
        serviceAccountingCode: itemType === "S" || itemType === "B" ? cleanIdentifier(row.service_accounting_code) : null,
        itemId: row.item_id,
      },
      vat,
      lineVatAed: amount(before.tax),
      lineAmountAed: amount(before.net + before.tax),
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
  const onlyExemptOrOutOfScope = lines.length > 0 && lines.every((line) => line.vat.category === "E" || line.vat.category === "O");
  // A tax invoice/credit note may not consist of E/O lines only (ibr-151-ae).
  const typeCode: DocumentTypeCode = isInvoice ? (onlyExemptOrOutOfScope ? "480" : "380") : (onlyExemptOrOutOfScope ? "81" : "381");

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
      reasonText: cleanText(header.reason),
      // A volume discount (VD) spans invoices: the preceding invoice MUST NOT be given (ibr-055-ae).
      precedingInvoice: preceding && reasonCode !== "VD" ? { id: preceding.id, number: preceding.invoice_number, issueDate: preceding.invoice_date } : null,
    };
  }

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
    fx: null,
    transactionFlags: transactionFlagString(parseTransactionFlags(header.einvoice_transaction_flags_json)),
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
      taxDate: header.tax_date || header.issue_date,
      calculationVersion: header.calculation_version,
      storedTotals: { subtotalMinor: header.subtotal_minor, taxMinor: header.tax_minor, totalMinor: header.total_minor },
      transactionFlagsJson: header.einvoice_transaction_flags_json,
      draftNumber: cleanIdentifier(header.draft_number),
      precedingEInvoiceStatus: !isInvoice && header.source_invoice_id
        ? (sqlite.prepare("SELECT status FROM einvoice_documents WHERE source_type = 'sales_invoice' AND source_id = ?").get(header.source_invoice_id) as { status: string } | undefined)?.status ?? null
        : null,
    },
  };
}

import { keepVersion } from "@/modules/history/history-service";
import type Database from "better-sqlite3";
import { addMinor } from "../calculations/money";
import { addAmount, addProjectAmount, costAccountCheck, keptAccountIds, ProjectAmount } from "./posting-helpers";
import { convertDocumentLinesToBase } from "@/modules/currency/conversion";
import { storedRateSnapshot, type RateSnapshot } from "@/modules/currency/validation";
import { effectiveProjectId } from "@/modules/projects/project-validation";
import { takeBackPosting } from "./posting-amendment-service";
import { formatDate } from "@/core/format";
import { closedPeriodText } from "./financial-lock-service";
import { postTransaction, type JournalLineInput } from "./posting-service";

type PostedPurchaseInvoice = { id: string; internalNumber: string; supplierId: string; invoiceDate: string; totalMinor: number; rate: RateSnapshot };
type PostedPurchaseInvoiceLine = { expenseAccountId: string; taxCodeId: string; projectId?: string | null; itemId?: string | null; netAmountMinor: number; taxAmountMinor: number; grossAmountMinor: number; /** It was on the posted document already, so what it uses may be inactive since. */ kept?: boolean };


/**
 * What a bill cost more (or less: negative) than the stock of its goods could
 * take, in the base currency, and why: they were used before the bill came,
 * received in a closed period, received on paper only, or received on the order
 * at another price.
 */
export type StockDifference = { itemId: string; amountMinor: number; reason: keyof typeof DIFFERENCE_REASONS };

const DIFFERENCE_REASONS = {
  used: "was used before the invoice",
  closed: "was received in a closed period",
  paper: "didn't go into stock",
  price: "came at another price on the order",
};

/**
 * A stock difference as it is booked in the bill's own entry: from the
 * inventory account, where the bill's line put it, to cost of sales. The
 * description says so and is how the entry is read again (`bookedStockDifferences`).
 */
export type BookedStockDifference = { /** Null when the item was renamed since. */ itemId: string | null; amountMinor: number; costAccountId: string; inventoryAccountId: string; projectId: string | null; description: string };
const DIFFERENCE = "Price difference: ";

/** Its goods took nothing of the bill (`coverDifferences`): that changes with every goods receipt and is worked out anew, unlike what the bill's own receipts couldn't take. */
export const isCoverDifference = ({ description }: Pick<BookedStockDifference, "description">) => [DIFFERENCE_REASONS.paper, DIFFERENCE_REASONS.price].some((reason) => description.endsWith(` ${reason}`));

/** Goods of the order's other receipts, that came at another price than the bill's. */
export const isPriceDifference = ({ description }: Pick<BookedStockDifference, "description">) => description.endsWith(` ${DIFFERENCE_REASONS.price}`);

type BillItem = { id: string; name: string; costAccountId: string; inventoryAccountId: string; projectIds: Set<string | null> };

/** The bill's items by id, with the projects of their lines. */
function billItems(sqlite: Database.Database, billId: string): Map<string, BillItem> {
  const rows = sqlite.prepare(`SELECT i.id, i.name, i.cost_of_sales_account_id AS costAccountId, pil.expense_account_id AS inventoryAccountId, COALESCE(pil.project_id, pi.project_id) AS projectId
    FROM purchase_invoice_lines pil INNER JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id INNER JOIN inventory_items i ON i.id = pil.item_id
    WHERE pi.id = ? ORDER BY pil.position`).all(billId) as (Omit<BillItem, "projectIds"> & { projectId: string | null })[];
  const items = new Map<string, BillItem>();
  for (const { projectId, ...item } of rows) {
    const known = items.get(item.id) ?? { ...item, projectIds: new Set() };
    known.projectIds.add(projectId);
    items.set(item.id, known);
  }
  return items;
}

/** The project of an item's lines, when they have one and the same. */
const projectOf = (item: BillItem) => (item.projectIds.size === 1 ? [...item.projectIds][0] : null);

/** The differences ready to book with the bill, one per item and reason. */
export function stockDifferenceEntries(sqlite: Database.Database, billId: string, differences: readonly StockDifference[]): BookedStockDifference[] {
  if (!differences.length) return [];
  const items = billItems(sqlite, billId);
  return [...Map.groupBy(differences, ({ itemId, reason }) => `${reason} ${itemId}`).values()].flatMap((same) => {
    const amountMinor = addMinor(same.map((difference) => difference.amountMinor));
    const item = items.get(same[0].itemId);
    if (!amountMinor || !item) return [];
    return [{ itemId: item.id, amountMinor, costAccountId: item.costAccountId, inventoryAccountId: item.inventoryAccountId, projectId: projectOf(item), description: `${DIFFERENCE}${item.name} ${DIFFERENCE_REASONS[same[0].reason]}` }];
  });
}

/** One entry for each item and reason, also when its receipts came on the bill one after the other. */
export function mergedStockDifferences(differences: readonly BookedStockDifference[]): BookedStockDifference[] {
  return [...Map.groupBy(differences, ({ description, costAccountId, inventoryAccountId }) => [description, costAccountId, inventoryAccountId].join("|")).values()].flatMap((same) => {
    const amountMinor = addMinor(same.map((difference) => difference.amountMinor));
    return amountMinor ? [{ ...same[0], amountMinor }] : [];
  });
}

/** The stock differences in the bill's live entry; posted again, it keeps them, on the projects its lines have now. */
export function bookedStockDifferences(sqlite: Database.Database, billId: string): BookedStockDifference[] {
  const rows = sqlite.prepare(`SELECT jl.account_id AS accountId, jl.project_id AS projectId, jl.description, jl.debit_minor - jl.credit_minor AS amountMinor
    FROM journal_entries je INNER JOIN journal_lines jl ON jl.journal_entry_id = je.id
    WHERE je.source_type = 'purchase_invoice' AND je.source_id = ? AND substr(jl.description, 1, ${DIFFERENCE.length}) = ? ORDER BY jl.position`).all(billId, DIFFERENCE) as { accountId: string; projectId: string | null; description: string; amountMinor: number }[];
  if (!rows.length) return [];
  const items = [...billItems(sqlite, billId).values()].sort((a, b) => b.name.length - a.name.length);
  // Booked in pairs: cost of sales first, then the inventory account.
  return rows.flatMap((cost, index) => {
    if (index % 2) return [];
    const item = items.find(({ name }) => cost.description.startsWith(`${DIFFERENCE}${name} `));
    return [{ itemId: item?.id ?? null, amountMinor: cost.amountMinor, costAccountId: cost.accountId, inventoryAccountId: rows[index + 1].accountId, projectId: item ? projectOf(item) : cost.projectId, description: cost.description }];
  });
}

/** What the bill's page says about them: "AED 150.00 is a cost of sales: ...". */
export function stockDifferenceNotes(sqlite: Database.Database, billId: string): { amountMinor: number; why: string }[] {
  return bookedStockDifferences(sqlite, billId).map(({ amountMinor, description }) => ({ amountMinor, why: description.slice(DIFFERENCE.length) }));
}

function buildJournalForPurchaseInvoice(sqlite: Database.Database, invoice: PostedPurchaseInvoice, invoiceLines: PostedPurchaseInvoiceLine[], differences: readonly BookedStockDifference[]) {
  const convertedLines = convertDocumentLinesToBase(invoiceLines, invoice.rate).lines;
  const settings = sqlite.prepare(`SELECT accounts_payable_account_id, input_vat_account_id, vat_output_account_id FROM business_accounting_settings WHERE id = 'default'`).get() as { accounts_payable_account_id: string; input_vat_account_id: string; vat_output_account_id: string | null } | undefined;
  if (!settings?.accounts_payable_account_id) throw new Error("Accounts payable account is not configured.");
  if (!settings.input_vat_account_id) throw new Error("Input VAT account is not configured.");
  const taxRows = sqlite.prepare("SELECT id, vat_category, is_recoverable, sales_tax_account_id, purchase_tax_account_id FROM tax_codes").all() as { id: string; vat_category: string | null; is_recoverable: number; sales_tax_account_id: string | null; purchase_tax_account_id: string | null }[];
  const taxById = new Map(taxRows.map((row) => [row.id, row]));
  const isCost = costAccountCheck(sqlite);
  const expenseDebits = new Map<string, ProjectAmount>();
  const taxDebits = new Map<string, number>();
  const taxCredits = new Map<string, number>();
  const importCredits = new Map<string, number>();
  for (const line of convertedLines) {
    if (!line.expenseAccountId) throw new Error("Purchase invoice line has no expense or inventory asset account.");
    const taxCode = taxById.get(line.taxCodeId);
    const nonRecoverableTax = taxCode?.is_recoverable ? 0 : line.baseTaxAmountMinor;
    addProjectAmount(expenseDebits, line.expenseAccountId, line.itemId && !isCost(line.expenseAccountId) ? null : line.projectId ?? null, line.baseNetAmountMinor + nonRecoverableTax);
    if (line.baseTaxAmountMinor > 0) {
      if (taxCode?.is_recoverable) {
        const accountId = taxCode.purchase_tax_account_id ?? settings.input_vat_account_id;
        if (!accountId) throw new Error("Input VAT account is not configured.");
        addAmount(taxDebits, accountId, line.baseTaxAmountMinor);
      }
      if (taxCode?.vat_category === "reverse_charge") {
        if (!taxCode.sales_tax_account_id) throw new Error("Output VAT account is not configured for Reverse Charge.");
        addAmount(taxCredits, taxCode.sales_tax_account_id, line.baseTaxAmountMinor);
      }
      if (taxCode?.vat_category === "import") {
        // Imported goods: the supplier charges no UAE VAT; the business self-assesses
        // output VAT (VAT201 Box 6) and recovers it above when recoverable (Box 10).
        const outputAccountId = taxCode.sales_tax_account_id ?? settings.vat_output_account_id;
        if (!outputAccountId) throw new Error("Output VAT account is not configured for Import VAT.");
        addAmount(importCredits, outputAccountId, line.baseTaxAmountMinor);
      }
    }
  }
  const lines: JournalLineInput[] = [];
  const side = (minor: number) => (minor > 0 ? { debitMinor: minor } : { creditMinor: -minor });
  for (const { accountId, projectId, amountMinor: debitMinor } of expenseDebits.values()) if (debitMinor > 0) lines.push({ accountId, description: `Purchases for ${invoice.internalNumber}`, debitMinor, supplierId: invoice.supplierId, projectId, reference: invoice.internalNumber });
  for (const { amountMinor, costAccountId, inventoryAccountId, projectId, description } of differences) {
    const line = { description, supplierId: invoice.supplierId, reference: invoice.internalNumber };
    lines.push({ ...line, accountId: costAccountId, projectId, ...side(amountMinor) }, { ...line, accountId: inventoryAccountId, ...side(-amountMinor) });
  }
  for (const [accountId, debitMinor] of taxDebits) if (debitMinor > 0) lines.push({ accountId, description: `Input VAT for ${invoice.internalNumber}`, debitMinor, supplierId: invoice.supplierId, reference: invoice.internalNumber });
  for (const [accountId, creditMinor] of taxCredits) if (creditMinor > 0) lines.push({ accountId, description: `Reverse-Charge Output VAT for ${invoice.internalNumber}`, creditMinor, supplierId: invoice.supplierId, reference: invoice.internalNumber });
  for (const [accountId, creditMinor] of importCredits) if (creditMinor > 0) lines.push({ accountId, description: `Import VAT (self-assessed) for ${invoice.internalNumber}`, creditMinor, supplierId: invoice.supplierId, reference: invoice.internalNumber });
  lines.push({ accountId: settings.accounts_payable_account_id, description: `Payable for ${invoice.internalNumber}`, creditMinor: convertedLines.reduce((sum, line) => sum + line.baseGrossAmountMinor, 0), supplierId: invoice.supplierId, reference: invoice.internalNumber });
  return lines;
}

/** `differences`: what the stock of its goods couldn't take (`stockDifferenceEntries`; when posted again `bookedStockDifferences` of the old entry). */
export function postPurchaseInvoice(sqlite: Database.Database, invoice: PostedPurchaseInvoice, invoiceLines: PostedPurchaseInvoiceLine[], differences: readonly BookedStockDifference[] = []) {
  const lineTotal = addMinor(invoiceLines.map((line) => line.grossAmountMinor));
  if (lineTotal !== invoice.totalMinor) throw new Error("Purchase invoice total does not match its lines.");
  return postTransaction(sqlite, {
    sourceType: "purchase_invoice", sourceId: invoice.id, date: invoice.invoiceDate, description: `Purchase Invoice ${invoice.internalNumber}`,
    lines: buildJournalForPurchaseInvoice(sqlite, invoice, invoiceLines, differences),
    keptAccountIds: [...keptAccountIds(sqlite, invoiceLines.map((line) => ({ ...line, accountId: line.expenseAccountId }))), ...differences.flatMap((difference) => [difference.costAccountId, difference.inventoryAccountId])],
  });
}

/** Posts a bill's entry again as the bill stands, with other stock differences. VAT and settlement stay. */
export function repostPurchaseInvoice(sqlite: Database.Database, billId: string, differences: readonly BookedStockDifference[]) {
  const bill = sqlite.prepare(`SELECT id, internal_number AS internalNumber, supplier_id AS supplierId, project_id AS projectId, invoice_date AS invoiceDate, tax_date AS taxDate, total_minor AS totalMinor,
      currency_code AS currencyCode, exchange_rate_to_base AS exchangeRateToBase, exchange_rate_date AS exchangeRateDate, exchange_rate_source AS exchangeRateSource
    FROM purchase_invoices WHERE id = ?`).get(billId) as PostedPurchaseInvoice & { projectId: string | null; taxDate: string } & Parameters<typeof storedRateSnapshot>[1];
  // The date is not up for choice here: goods were added to the bill, or one of its receipts changed.
  const closed = closedPeriodText(sqlite, bill.invoiceDate);
  if (closed) throw new Error(`${closed} This changes the entry of purchase invoice ${bill.internalNumber} of ${formatDate(bill.invoiceDate)}: open the period in Settings first, and close it again after.`);
  const lines = sqlite.prepare(`SELECT expense_account_id AS expenseAccountId, tax_code_id AS taxCodeId, project_id AS projectId, item_id AS itemId, net_amount_minor AS netAmountMinor, tax_amount_minor AS taxAmountMinor, gross_amount_minor AS grossAmountMinor
    FROM purchase_invoice_lines WHERE purchase_invoice_id = ? ORDER BY position`).all(billId) as PostedPurchaseInvoiceLine[];
  keepVersion(sqlite, { type: "purchase_invoice", id: billId, action: "edited", reason: "The cost of its goods changed" });
  takeBackPosting(sqlite, { sourceType: "purchase_invoice", documentId: billId, documentLabel: "Purchase Invoice", documentNumber: bill.internalNumber });
  return postPurchaseInvoice(sqlite, { ...bill, rate: storedRateSnapshot(sqlite, bill) }, lines.map((line) => ({ ...line, projectId: effectiveProjectId(line.projectId, bill.projectId), kept: true })), differences);
}

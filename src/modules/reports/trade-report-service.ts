import { purchaseDocumentNameSql } from "@/modules/documents/engine/purchase-document-name";
import { hasActionPermission } from "@/core/permissions/permissions";
import { getBusinessDb } from "@/core/db/business";
import { addDaysIso, validIsoDate } from "@/core/dates";
import { getBusinessTodayIso } from "@/core/format";
import { compareNamesNumeric } from "@/lib/compare-text";
import { addMinor, roundMinorRatio } from "@/modules/accounting/calculations/money";
import { convertDocumentLinesToBase } from "@/modules/currency/conversion";
import type { RateSnapshot } from "@/modules/currency/validation";
import { lineMatchKey } from "@/modules/documents/engine/order-invoicing-math";
import { agreedLines, agreementsOf, invoicesOfAgreements } from "@/modules/documents/engine/invoice-agreement";
import { SALES_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import { countedInvoiceWhere, notFullyCredited, SALES_ORDER_SIDE } from "@/modules/documents/engine/order-invoicing";
import { lineTitle } from "@/modules/documents/line-description";
import { endsToday } from "./later-entries";
import { reportEnd } from "./report-periods";
import { getProfitAndLoss } from "./report-service";
import { soldQuantities, type InvoicedGoods, type OrderedGoods } from "./sold-quantity";

/*
 * Sales by customer, sales by item, purchases by supplier: the lines of posted
 * documents, in base currency, on the date and with the sign of their journal
 * entry. A void one has no entry and doesn't count. One voided before v97 does
 * count in its own period and is taken off in that of the void, as in the
 * profit and loss.
 */

export type TradeSide = "sales" | "purchases";
export type TradeFilters = {
  dateFrom?: string;
  dateTo?: string;
  projectId?: string;
  partyId?: string;
  itemId?: string;
  /** Free-text lines with this title (lineTitle); "" is every line. */
  text?: string;
};

const SIDES = {
  sales: {
    parties: "customers", partyColumn: "customer_id", account: "sales_account_id", profitType: "income",
    invoice: { source: "sales_invoice", table: "sales_invoices", lines: "sales_invoice_lines", parent: "invoice_id", number: "d.invoice_number" },
    note: { source: "sales_credit_note", table: "sales_credit_notes", lines: "sales_credit_note_lines", parent: "credit_note_id", number: "d.credit_note_number" },
  },
  purchases: {
    parties: "suppliers", partyColumn: "supplier_id", account: "expense_account_id", profitType: "expense",
    invoice: { source: "purchase_invoice", table: "purchase_invoices", lines: "purchase_invoice_lines", parent: "purchase_invoice_id", number: purchaseDocumentNameSql("d") },
    note: { source: "debit_note", table: "debit_notes", lines: "debit_note_lines", parent: "debit_note_id", number: "d.debit_note_number" },
  },
} as const;

type StoredLine = RateSnapshot & {
  entryId: string; entryNumber: string; date: string; sourceType: string; documentId: string; number: string; lineId: string;
  /** The sales order it invoices. */
  orderId: string | null;
  partyId: string; partyName: string; itemId: string | null; itemName: string | null; sku: string | null; unitName: string | null;
  description: string; quantityMicros: number; netAmountMinor: number; taxAmountMinor: number; grossAmountMinor: number;
  accountType: string; claimable: number;
};

export type TradeLine = StoredLine & {
  kind: "invoice" | "note";
  /** 1 adds to sales or purchases, -1 takes off: a credit or debit note, or the void of an invoice. */
  sign: 1 | -1;
  title: string;
  netMinor: number;
  /** VAT charged on the document (none on a reverse-charge purchase). */
  vatMinor: number;
  /** VAT that is part of the cost. */
  blockedVatMinor: number;
};

/** What free-text lines are grouped by: the first line of the description. */
const sameTitle = (title: string) => title.toLowerCase();

export function listTradeLines(businessId: string, userId: string, side: TradeSide, filters: TradeFilters): TradeLine[] {
  const { sqlite } = getBusinessDb(businessId, userId);
  const config = SIDES[side];
  const params = {
    from: validIsoDate(filters.dateFrom) ?? "0000-01-01", to: reportEnd(filters.dateTo, filters.dateFrom),
    projectId: filters.projectId ?? "", partyId: filters.partyId ?? "", itemId: filters.itemId ?? "",
  };
  const lines = (["invoice", "note"] as const).flatMap((kind) => {
    const doc = config[kind];
    const rows = sqlite.prepare(`
      SELECT je.id AS entryId, je.entry_number AS entryNumber, je.date, je.source_type AS sourceType, d.id AS documentId, ${doc.number} AS number, l.id AS lineId,
        ${doc.source === "sales_invoice" ? "d.sales_order_id" : "NULL"} AS orderId,
        p.id AS partyId, p.name AS partyName, i.id AS itemId, i.name AS itemName, i.sku,
        (SELECT u.code FROM units_of_measure u WHERE u.id = i.unit_id) AS unitName,
        l.description, l.quantity_micros AS quantityMicros, l.net_amount_minor AS netAmountMinor,
        l.tax_amount_minor AS taxAmountMinor, l.gross_amount_minor AS grossAmountMinor,
        a.type AS accountType, COALESCE(t.is_recoverable, 0) AS claimable,
        d.currency_code AS currencyCode, d.exchange_rate_to_base AS exchangeRateToBase,
        d.exchange_rate_date AS exchangeRateDate, d.exchange_rate_source AS exchangeRateSource,
        c.minor_unit AS currencyMinorUnit, base.code AS baseCurrencyCode, base.minor_unit AS baseMinorUnit
      FROM journal_entries je
      INNER JOIN ${doc.table} d ON d.id = je.source_id
      INNER JOIN ${doc.lines} l ON l.${doc.parent} = d.id
      INNER JOIN ${config.parties} p ON p.id = d.${config.partyColumn}
      INNER JOIN accounts a ON a.id = l.${config.account}
      INNER JOIN currencies c ON c.code = d.currency_code
      INNER JOIN business_currency_settings bcs ON bcs.id = 'default'
      INNER JOIN currencies base ON base.code = bcs.base_currency_code
      LEFT JOIN tax_codes t ON t.id = l.tax_code_id
      LEFT JOIN inventory_items i ON i.id = l.item_id
      WHERE je.status = 'posted' AND je.source_type IN ('${doc.source}', '${doc.source}_void') AND je.date >= @from AND je.date <= @to
        AND (@projectId = '' OR COALESCE(NULLIF(l.project_id, ''), d.project_id) = @projectId)
        AND (@partyId = '' OR p.id = @partyId) AND (@itemId = '' OR i.id = @itemId)
      ORDER BY je.date, je.entry_number, l.position
    `).all(params) as StoredLine[];
    return rows.map((row): TradeLine => {
      const [base] = convertDocumentLinesToBase([row], row).lines;
      const sign = (kind === "invoice") === (row.sourceType === doc.source) ? 1 : -1;
      return {
        ...row, kind, sign, title: lineTitle(row.description),
        netMinor: sign * base.baseNetAmountMinor,
        vatMinor: sign * addMinor([base.baseGrossAmountMinor, -base.baseNetAmountMinor]),
        blockedVatMinor: side === "purchases" && !row.claimable ? sign * base.baseTaxAmountMinor : 0,
      };
    });
  });
  return filters.text ? lines.filter((line) => !line.itemId && sameTitle(line.title) === sameTitle(filters.text!)) : lines;
}

/** The documents a report leaves out because they are dated after today; 0 when another end was chosen. */
export const countLaterDocuments = (businessId: string, userId: string, side: TradeSide, filters: TradeFilters) =>
  (endsToday(filters) ? new Set(listTradeLines(businessId, userId, side, { ...filters, dateFrom: addDaysIso(getBusinessTodayIso(), 1), dateTo: "9999-12-31" }).map((line) => line.entryId)).size : 0);

const total = <T>(rows: readonly T[], amount: (row: T) => number) => addMinor(rows.map(amount));
const amountsOf = (lines: readonly TradeLine[]) => {
  const netMinor = total(lines.filter((line) => line.kind === "invoice"), (line) => line.netMinor);
  const creditMinor = total(lines.filter((line) => line.kind === "note"), (line) => line.netMinor);
  return { netMinor, creditMinor, afterMinor: addMinor([netMinor, creditMinor]) };
};

/** The rows in the order asked for in the address (`sort`, `dir`); amounts start with the largest, names with A. */
function sorted<R extends { name: string }>(rows: R[], keys: readonly (keyof R & string)[], query: { sort?: string; dir?: string }, fallback: keyof R & string) {
  const key = keys.find((entry) => entry === query.sort) ?? fallback;
  const dir = query.dir === "asc" || query.dir === "desc" ? query.dir : key === "name" ? "asc" : "desc";
  const byName = (a: R, b: R) => compareNamesNumeric(a.name, b.name);
  const compare = (a: R, b: R) => (key === "name" ? byName(a, b) : Number(a[key] ?? 0) - Number(b[key] ?? 0));
  return { sort: { key: key as string, dir: dir as "asc" | "desc" }, rows: [...rows].sort((a, b) => (dir === "asc" ? 1 : -1) * compare(a, b) || byName(a, b)) };
}

export type TradeSort = ReturnType<typeof sorted>["sort"];
type SortQuery = { sort?: string; dir?: string };

/**
 * From the report's total to the profit and loss of the same period (accrual).
 * Null when a filter is on: the profit and loss has none to compare with. Null
 * too for whoever may not open the profit and loss.
 */
function profitLossCheck(businessId: string, userId: string, side: TradeSide, lines: readonly TradeLine[], filters: TradeFilters) {
  if (filters.projectId || filters.partyId || !hasActionPermission(businessId, userId, "financials", "view")) return null;
  const { profitType } = SIDES[side];
  const inProfit = lines.filter((line) => line.accountType === profitType);
  const reportMinor = total(lines, (line) => line.netMinor);
  const elsewhereMinor = addMinor([total(inProfit, (line) => line.netMinor), -reportMinor]);
  const blockedMinor = total(inProfit, (line) => line.blockedVatMinor);
  const profitLossMinor = total(getProfitAndLoss(businessId, userId, filters.dateFrom, filters.dateTo).filter((row) => row.type === profitType), (row) => row.net_minor);
  const sales = side === "sales";
  return {
    rows: [
      { label: "Total of this report", amountMinor: reportMinor },
      { label: sales ? "Invoiced to balance sheet accounts" : "Stock and other balance sheet accounts", amountMinor: elsewhereMinor },
      { label: "VAT that can't be claimed", amountMinor: blockedMinor },
      { label: sales ? "Income from other entries" : "Costs from other entries", amountMinor: addMinor([profitLossMinor, -reportMinor, -elsewhereMinor, -blockedMinor]) },
    ].filter((row, index) => index === 0 || row.amountMinor !== 0),
    total: { label: sales ? "Income in the profit and loss" : "Costs in the profit and loss", amountMinor: profitLossMinor },
  };
}
export type ProfitLossCheck = NonNullable<ReturnType<typeof profitLossCheck>>;

export type PartyTradeRow = { id: string; name: string; invoices: number; netMinor: number; creditMinor: number; afterMinor: number; vatMinor: number; totalMinor: number };

/** Sales by customer, or purchases by supplier. */
export function getTradeByParty(businessId: string, userId: string, side: TradeSide, filters: TradeFilters & SortQuery) {
  const lines = listTradeLines(businessId, userId, side, filters);
  const row = (id: string, name: string, own: readonly TradeLine[]): PartyTradeRow => {
    const documents = (sign: 1 | -1) => new Set(own.filter((line) => line.kind === "invoice" && line.sign === sign).map((line) => line.documentId));
    const amounts = amountsOf(own);
    const vatMinor = total(own, (line) => line.vatMinor);
    // An invoice voided within the period does not count; one voided later was counted then.
    return { id, name, invoices: documents(1).difference(documents(-1)).size, ...amounts, vatMinor, totalMinor: addMinor([amounts.afterMinor, vatMinor]) };
  };
  const parties = [...Map.groupBy(lines, (line) => line.partyId)].map(([id, own]) => row(id, own[0].partyName, own))
    .filter((party) => party.invoices || party.netMinor || party.creditMinor || party.vatMinor);
  return {
    ...sorted(parties, ["name", "invoices", "netMinor", "creditMinor", "afterMinor", "vatMinor", "totalMinor"], filters, "afterMinor"),
    totals: row("", "Total", lines),
    check: profitLossCheck(businessId, userId, side, lines, filters),
  };
}

const goodsKey = (row: { orderId: string; itemId: string | null; description: string }) => `${row.orderId}|${lineMatchKey(row.itemId, row.description)}`;

/** The quantity each invoice line of these orders, quotes and pro formas sold, from all invoices of it (`soldQuantities`): a filter or period changes nothing about it. */
function soldOnAgreements(businessId: string, userId: string, lines: readonly TradeLine[]): ReadonlyMap<string, number> {
  return new Map([...soldOnOrders(businessId, userId, lines), ...soldWithoutOrder(businessId, userId, lines)]);
}

type AgreedGoods = OrderedGoods & { orderId: string; itemId: string | null; description: string };
const soldOf = (agreed: readonly AgreedGoods[], invoiced: readonly (AgreedGoods & InvoicedGoods)[]) => {
  const agreedByKey = Map.groupBy(agreed, goodsKey);
  return [...Map.groupBy(invoiced, goodsKey)].flatMap(([key, own]) => [...soldQuantities(agreedByKey.get(key) ?? [], own)]);
};
const SOLD_COLUMNS = `l.item_id AS itemId, l.description, l.quantity_micros AS quantityMicros, l.unit_price_minor AS unitPriceMinor, l.net_amount_minor AS netMinor`;
const INVOICED_COLUMNS = `l.id, si.id AS invoiceId, ${SOLD_COLUMNS}, l.part_unit_price_minor AS agreedPriceMinor, l.part_unit_price_minor IS NOT NULL OR l.already_invoiced_minor > 0 AS saysPart`;

/**
 * Of a quote or pro forma without an order, as far as its lines say that they
 * are parts. Those from before say nothing, and count as they stand.
 */
function soldWithoutOrder(businessId: string, userId: string, lines: readonly TradeLine[]): (readonly [string, number])[] {
  const { sqlite } = getBusinessDb(businessId, userId);
  const ids = [...new Set(lines.flatMap((line) => (line.kind === "invoice" && !line.orderId ? [line.documentId] : [])))];
  const inParts = sqlite.prepare(`SELECT DISTINCT invoice_id FROM sales_invoice_lines WHERE invoice_id IN (SELECT value FROM json_each(?)) AND (part_unit_price_minor IS NOT NULL OR already_invoiced_minor > 0)`).pluck().all(JSON.stringify(ids)) as string[];
  if (!inParts.length) return [];
  const named = [...new Set(agreementsOf(sqlite, SALES_FULFILMENT, inParts).values())];
  if (!named.length) return [];
  // The other invoices of them too, whatever the period.
  const all = invoicesOfAgreements(sqlite, SALES_FULFILMENT, named);
  const agreed = agreedLines(sqlite, SALES_FULFILMENT, named).map((line) => ({ ...line, orderId: line.agreement }));
  const currencies = new Map(agreed.map((line) => [line.orderId, line.currencyCode]));
  const invoiced = (sqlite.prepare(`SELECT ${INVOICED_COLUMNS}, si.currency_code AS currencyCode, si.document_status <> 'void' AND ${notFullyCredited(SALES_ORDER_SIDE)}
        AND NOT EXISTS (SELECT 1 FROM sales_invoices r WHERE r.replaces_invoice_id = si.id AND r.document_status <> 'void') AS counts
      FROM sales_invoices si INNER JOIN sales_invoice_lines l ON l.invoice_id = si.id
      WHERE si.id IN (SELECT value FROM json_each(?)) AND si.document_status IN ('posted', 'void') ORDER BY si.created_at, si.rowid, l.position`)
    .all(JSON.stringify([...all.keys()])) as (Omit<AgreedGoods, "orderId"> & InvoicedGoods & { currencyCode: string })[])
    .map((line) => ({ ...line, orderId: all.get(line.invoiceId)! })).filter((line) => currencies.get(line.orderId) === line.currencyCode);
  return soldOf(agreed, invoiced);
}

function soldOnOrders(businessId: string, userId: string, lines: readonly TradeLine[]): (readonly [string, number])[] {
  const orderIds = JSON.stringify([...new Set(lines.flatMap((line) => (line.kind === "invoice" && line.orderId) || []))]);
  if (orderIds === "[]") return [];
  const { sqlite } = getBusinessDb(businessId, userId);
  const ordered = sqlite.prepare(`SELECT l.order_id AS orderId, ${SOLD_COLUMNS} FROM sales_order_lines l
    WHERE l.order_id IN (SELECT value FROM json_each(?)) ORDER BY l.order_id, l.position`).all(orderIds) as AgreedGoods[];
  // Another currency than the order's can't be compared with it, so those lines count as they stand.
  const invoiced = sqlite.prepare(`SELECT ${INVOICED_COLUMNS}, si.sales_order_id AS orderId, ${countedInvoiceWhere(SALES_ORDER_SIDE, "IS NOT NULL")} AS counts
    FROM sales_invoices si INNER JOIN sales_orders o ON o.id = si.sales_order_id INNER JOIN sales_invoice_lines l ON l.invoice_id = si.id
    WHERE si.sales_order_id IN (SELECT value FROM json_each(?)) AND si.document_status IN ('posted', 'void') AND si.currency_code = o.currency_code
    ORDER BY si.created_at, si.rowid, l.position`).all(orderIds) as (AgreedGoods & InvoicedGoods)[];
  return soldOf(ordered, invoiced);
}

export type ItemTradeRow = {
  id: string; name: string; sku: string | null; unitName: string | null;
  /** Invoiced (`soldQuantities`); credit notes don't lower it, since many only change a price. */
  quantityMicros: number;
  netMinor: number; creditMinor: number; afterMinor: number;
  /** Net sales per unit, before credit notes. Null without a quantity. */
  averageMinor: number | null;
};

/** Sales by item, with the lines that have no item by their description. */
export function getSalesByItem(businessId: string, userId: string, filters: TradeFilters & SortQuery) {
  const lines = listTradeLines(businessId, userId, "sales", filters);
  const sold = soldOnAgreements(businessId, userId, lines);
  const row = (id: string, own: readonly TradeLine[]): ItemTradeRow => {
    const amounts = amountsOf(own);
    const quantityMicros = addMinor(own.map((line) => (line.kind === "invoice" ? line.sign * (sold.get(line.lineId) ?? line.quantityMicros) : 0)));
    const sign = quantityMicros < 0 ? -1 : 1;
    const [first] = own;
    return {
      id, name: first.itemName ?? first.title, sku: first.sku, unitName: first.unitName, quantityMicros, ...amounts,
      averageMinor: quantityMicros ? roundMinorRatio(BigInt(sign * amounts.netMinor) * 10_000n, BigInt(sign * quantityMicros)) : null,
    };
  };
  const rows = (own: TradeLine[], key: (line: TradeLine) => string) => sorted(
    [...Map.groupBy(own, key)].map(([id, group]) => row(id, group)).filter((entry) => entry.quantityMicros || entry.netMinor || entry.creditMinor),
    ["name", "quantityMicros", "netMinor", "creditMinor", "afterMinor", "averageMinor"], filters, "afterMinor",
  );
  const freeText = lines.filter((line) => !line.itemId);
  const items = rows(lines.filter((line) => line.itemId), (line) => line.itemId!);
  return {
    sort: items.sort,
    items: items.rows,
    freeText: { rows: rows(freeText, (line) => sameTitle(line.title)).rows, ...amountsOf(freeText) },
    totals: amountsOf(lines),
    check: profitLossCheck(businessId, userId, "sales", lines, filters),
  };
}

/** The columns after the name, on the page and in print; the keys are what the rows sort by. */
const partyColumns = (net: string, notes: string): [keyof PartyTradeRow, string][] =>
  [["invoices", "Invoices"], ["netMinor", net], ["creditMinor", notes], ["afterMinor", `Net after ${notes.toLowerCase()}`], ["vatMinor", "VAT"], ["totalMinor", "Total"]];
export const PARTY_REPORTS = {
  "sales-by-customer": { side: "sales", title: "Sales by customer", party: "Customer", partyPath: "customers", columns: partyColumns("Net sales", "Credit notes") },
  "purchases-by-supplier": { side: "purchases", title: "Purchases by supplier", party: "Supplier", partyPath: "suppliers", columns: partyColumns("Net purchases", "Debit notes") },
} as const;
export const ITEM_COLUMNS: readonly [keyof ItemTradeRow, string][] =
  [["quantityMicros", "Quantity"], ["averageMinor", "Average price"], ["netMinor", "Net sales"], ["creditMinor", "Credit notes"], ["afterMinor", "Net after credit notes"]];

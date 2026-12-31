import "server-only";

import { shownNumberSql } from "@/lib/document-name";
import { supplierPaperNameSql } from "@/modules/documents/record-names";
import { purchaseDocumentNameSql } from "@/modules/documents/engine/purchase-document-name";
import type { NoteDocumentRow } from "@/components/documents/note-document-table";
import type { TradeDocumentRow } from "@/components/documents/trade-document-table";
import { sanitizePageSize, type DocumentListQuery } from "@/lib/list-query-params";
import { journalSourceLabel } from "@/modules/accounting/journal-source";
import { manualJournalWordsSql } from "@/modules/accounting/services/journal-words-sql";
import { isPayrollSource, PAYROLL_DAY, payrollSourceSql } from "@/modules/accounting/services/payroll-privacy";
import type { JournalEntryRow } from "@/modules/accounting/components/journal-table";
import type { PermissionScope } from "@/core/permissions/module-access";
import type { CustomFieldEntityType } from "@/modules/custom-fields/custom-field-input";
import { quoteStatusSql } from "@/modules/documents/quote-status";
import { convertibleQuotes, listOrderInvoicing, PURCHASE_ORDER_SIDE, SALES_ORDER_SIDE, type OrderSide } from "@/modules/documents/engine/order-invoicing";
import { INVOICING_STATUSES } from "@/modules/documents/engine/order-invoicing-math";
import { canBeInvoiced } from "@/modules/documents/engine/invoice-deliveries";
import { PURCHASE_FULFILMENT, SALES_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import { USES_LOCATIONS_SQL } from "@/modules/inventory/inventory-location-service";
import type { StockDocumentRow } from "@/modules/inventory/stock-document-table";
import { PAYROLL_LISTS } from "@/modules/payroll/payroll-list-sources";
import { queryDocumentList, type DocumentListSource } from "./document-list-query";

const CURRENCY_JOIN = "INNER JOIN currencies cur ON cur.code = d.currency_code";
const CURRENCY = { code: "d.currency_code", minorUnit: "cur.minor_unit" };
const text = (sql: string) => `COALESCE(${sql}, '')`;
/** Names sort whatever their case. */
const name = (sql: string) => `${sql} COLLATE NOCASE`;

type Party = { table: "customers" | "suppliers"; column: "customer_id" | "supplier_id"; filter: "customerId" | "supplierId" };
const CUSTOMER: Party = { table: "customers", column: "customer_id", filter: "customerId" };
const SUPPLIER: Party = { table: "suppliers", column: "supplier_id", filter: "supplierId" };
const partyJoin = (party: Party) => `INNER JOIN ${party.table} p ON p.id = d.${party.column}`;
/** `byName`: lists whose party filter has always held the name (old links do too). */
const partyOptions = (table: string, party: Party, byName = false) =>
  `SELECT DISTINCT p.${byName ? "name" : "id"} AS value, p.name AS label FROM ${table} d ${partyJoin(party)} ORDER BY p.name COLLATE NOCASE`;

/** A document's projects are its lines'; a line without one has the document's. */
const lineProject = "COALESCE(l.project_id, d.project_id)";
const projectFilter = (lines: string, parent: string) => `EXISTS (SELECT 1 FROM ${lines} l WHERE l.${parent} = d.id AND ${lineProject} = ?)`;
const projectOptions = (table: string, lines: string, parent: string) =>
  `SELECT DISTINCT pr.id AS value, pr.name AS label FROM ${lines} l INNER JOIN ${table} d ON d.id = l.${parent} INNER JOIN projects pr ON pr.id = ${lineProject} ORDER BY pr.name COLLATE NOCASE`;

type TradeList = {
  scope: PermissionScope;
  table: string;
  lines: string;
  parent: string;
  noun: "quote" | "order" | "proforma";
  party: Party;
  date: string;
  expected: string;
  status: "document_status" | "status";
  /** The status column's id (kept from before, for saved columns and links). */
  statusColumn: "documentStatus" | "status";
  /** Statuses left out of the total, unless the list is filtered to one of them. */
  notTotalled: readonly string[];
  /** Counted beside the total ("Accepted", "Active orders"). */
  counted?: readonly string[];
  orders?: OrderSide;
  /** Quotes: "expired" is worked out from the date, and what can still be ordered or invoiced. */
  quotes?: OrderSide;
  proforma?: { order: "sales_order" | "purchase_order"; invoice: "sales_invoice" | "purchase_invoice"; /** Its name in SQL, with the table as `i`. */ invoiceName: string };
  /** The supplier numbers it (`reference`): called by his number, ours stands where the reference is. */
  theirs?: boolean;
  entity: CustomFieldEntityType;
};

const inList = (column: string, values: readonly string[]) => `${column} IN (${values.map((value) => `'${value}'`).join(", ")})`;

/** Quotes, orders and pro formas. */
function tradeList({ scope, table, lines, parent, noun, party, date, expected, status, statusColumn, notTotalled, counted, orders, quotes, proforma, theirs, entity }: TradeList): DocumentListSource<TradeDocumentRow> {
  const ours = `${noun}_number`;
  const statusSql = `d.${status}`;
  /** The word on the badge, which the filter and the sorting go by. */
  const shownStatus = quotes ? quoteStatusSql(statusSql, `d.${expected}`) : statusSql;
  const invoicing = orders && {
    shown: inList(statusSql, [orders.open, orders.done]),
    status: "COALESCE(inv.status, 'not_invoiced')",
    minor: "COALESCE(inv.minor, 0)",
  };
  const columns: Record<string, string> = {
    id: "d.id",
    number: theirs ? supplierPaperNameSql("d", ours) : `d.${ours}`,
    partyId: "p.id",
    partyName: "p.name",
    date: `d.${date}`,
    expectedDate: `d.${expected}`,
    reference: theirs ? `d.${ours}` : "d.reference",
    totalMinor: "d.total_minor",
    currencyCode: "d.currency_code",
    currencyMinorUnit: "cur.minor_unit",
    status: statusSql,
    ...(quotes ? { shownStatus } : {}),
    ...(invoicing ? { invoicingStatus: invoicing.status, invoicedMinor: invoicing.minor } : {}),
    ...(proforma
      ? { asked: "d.request_total_minor", orderId: `d.${proforma.order}_id`, orderNumber: "o.order_number", invoiceId: `d.${proforma.invoice}_id`, invoiceNumber: proforma.invoiceName }
      : {}),
  };
  return {
    scope,
    table,
    joins: `${partyJoin(party)} ${CURRENCY_JOIN}
      ${invoicing ? "LEFT JOIN inv ON inv.id = d.id" : ""}
      ${proforma ? `LEFT JOIN ${proforma.order}s o ON o.id = d.${proforma.order}_id LEFT JOIN ${proforma.invoice}s i ON i.id = d.${proforma.invoice}_id` : ""}`,
    lookup: orders && ((sqlite) => {
      const invoiced = (sqlite.prepare(`SELECT DISTINCT ${orders.invoiceOrder} AS id FROM ${orders.invoices} WHERE ${orders.invoiceOrder} IS NOT NULL AND document_status = 'posted'`).all() as { id: string }[]).map((row) => row.id);
      const rows = [...listOrderInvoicing(sqlite, orders, invoiced)].map(([id, summary]) => [id, summary.status, summary.invoicedTotalMinor]);
      // The cast lets SQLite index the id; without it every order is compared with every other.
      return {
        sql: "WITH inv AS MATERIALIZED (SELECT CAST(value ->> 0 AS TEXT) AS id, value ->> 1 AS status, value ->> 2 AS minor FROM json_each(?))",
        params: [JSON.stringify(rows)],
      };
    }),
    columns,
    toRow: proforma
      ? ({ asked, orderId, orderNumber, invoiceId, invoiceNumber, ...row }) => ({ ...row, extra: { asked, orderId, orderNumber, invoiceId, invoiceNumber } }) as unknown as TradeDocumentRow
      : undefined,
    complete: quotes && ((sqlite, rows) => {
      const { convertible, ordered } = convertibleQuotes(sqlite, quotes, rows as { id: string; status: string }[]);
      return rows.map((row) => ({ ...row, convertible: convertible.has(row.id as string), ordered: ordered.has(row.id as string) }));
    }),
    // What the customer or supplier reads out: their number, the subject, the draft it once was.
    search: [`d.${ours}`, "p.name", "d.reference", "d.subject", "d.draft_number"],
    searchAmounts: ["d.total_minor", ...(proforma ? ["d.request_total_minor"] : [])],
    versions: proforma ? undefined : `d.${ours}`,
    filters: {
      status: `${shownStatus} = ?`,
      [party.filter]: `d.${party.column} = ?`,
      projectId: projectFilter(lines, parent),
      from: `d.${date} >= ?`,
      to: `d.${date} <= ?`,
      ...(invoicing ? { invoicing: `${invoicing.shown} AND ${invoicing.status} = ?` } : {}),
    },
    // A replaced revision shows only when asked for: the current one stands for the document.
    hidden: `${statusSql} <> 'superseded'`,
    sort: {
      [`${noun}_number`]: columns.number,
      [`${party.filter === "customerId" ? "customer" : "supplier"}_name`]: name("p.name"),
      date: columns.date,
      expected_date: columns.expectedDate,
      reference: text(columns.reference),
      total_minor: columns.totalMinor,
      [statusColumn]: shownStatus,
      ...(invoicing ? { invoiced_minor: invoicing.minor, invoicing_status: invoicing.status } : {}),
      ...(proforma ? { asked: columns.asked, order: text(columns.orderNumber), invoice: text(columns.invoiceNumber) } : {}),
    },
    orderBy: `d.${date} DESC, d.created_at DESC, d.rowid DESC`,
    currency: CURRENCY,
    totals: {
      counted: (filtered) => (notTotalled.includes(filtered) ? "1" : `NOT ${inList(statusSql, notTotalled)}`),
      amounts: { total: proforma ? columns.asked : columns.totalMinor, ...(invoicing ? { invoiced: `CASE WHEN ${invoicing.shown} THEN ${invoicing.minor} ELSE 0 END` } : {}) },
      counts: counted ? { highlighted: inList(statusSql, counted) } : {},
    },
    options: { parties: partyOptions(table, party), projects: projectOptions(table, lines, parent) },
    customFieldEntity: entity,
  };
}

type NoteList = {
  scope: PermissionScope;
  table: string;
  lines: string;
  parent: string;
  noun: string;
  party: Party;
  date: string;
  /** Column ids, kept from before. */
  ids: { total: string; status: string };
  invoice?: { column: string };
  entity: CustomFieldEntityType;
};

/** Credit notes and debit notes. */
function noteList({ scope, table, lines, parent, noun, party, date, ids, invoice, entity }: NoteList): DocumentListSource<NoteDocumentRow> {
  const projects = `(SELECT DISTINCT pr.id, pr.name FROM ${lines} l INNER JOIN projects pr ON pr.id = ${lineProject} WHERE l.${parent} = d.id)`;
  return {
    scope,
    table,
    joins: `${partyJoin(party)} ${CURRENCY_JOIN} ${invoice ? `INNER JOIN sales_invoices i ON i.id = d.${invoice.column}` : ""}`,
    columns: {
      id: "d.id",
      number: `d.${noun}_number`,
      partyId: "p.id",
      partyName: "p.name",
      date: `d.${date}`,
      reference: "d.reference",
      totalMinor: "d.total_minor",
      currencyCode: "d.currency_code",
      currencyMinorUnit: "cur.minor_unit",
      status: "d.document_status",
      ...(invoice ? { invoiceId: "i.id", invoiceNumber: "i.invoice_number", projects: `(SELECT json_group_array(json_object('id', id, 'name', name)) FROM ${projects})` } : {}),
    },
    toRow: invoice ? (row) => ({ ...row, projects: JSON.parse(String(row.projects)) }) as unknown as NoteDocumentRow : undefined,
    searchAmounts: ["d.total_minor"],
    search: [`d.${noun}_number`, "p.name", "d.reference", "d.draft_number", ...(invoice ? [] : ["(SELECT CONCAT_WS(' ', pi.supplier_invoice_number, pi.internal_number) FROM purchase_invoices pi WHERE pi.id = d.purchase_invoice_id)"]), ...(invoice ? ["i.invoice_number", `(SELECT GROUP_CONCAT(name, ' ') FROM ${projects})`] : [])],
    filters: {
      status: "d.document_status = ?",
      [party.filter]: invoice ? "p.name = ?" : `d.${party.column} = ?`,
      projectId: projectFilter(lines, parent),
      from: `d.${date} >= ?`,
      to: `d.${date} <= ?`,
    },
    sort: {
      [`${noun}_number`]: `d.${noun}_number`,
      [`${party.filter === "customerId" ? "customer" : "supplier"}_name`]: name("p.name"),
      [date]: `d.${date}`,
      [ids.total]: "d.total_minor",
      [ids.status]: "d.document_status",
      reference: text("d.reference"),
      ...(invoice ? { [invoice.column]: "i.invoice_number" } : {}),
    },
    orderBy: `d.${date} DESC, d.created_at DESC, d.rowid DESC`,
    currency: CURRENCY,
    totals: { counted: () => "d.document_status <> 'void'", amounts: { total: "d.total_minor" } },
    options: { parties: partyOptions(table, party, Boolean(invoice)), projects: projectOptions(table, lines, parent) },
    customFieldEntity: entity,
  };
}

type StockList = {
  scope: "delivery-notes" | "goods-receipts";
  table: string;
  numberColumn: string;
  party: Party;
  side: "sales" | "purchase";
  /** The name of its invoice in SQL, with the table as `i`. */
  invoiceName: string;
  /** The supplier numbers it, as on `TradeList`. */
  theirs?: boolean;
  entity: CustomFieldEntityType;
};

/** Delivery notes and goods receipts. */
function stockList({ scope, table, numberColumn, party, side, invoiceName, theirs, entity }: StockList): DocumentListSource<StockDocumentRow> {
  const linked = `CONCAT_WS(', ', ${theirs ? supplierPaperNameSql("q", "quote_number") : "q.quote_number"}, o.order_number, ${invoiceName})`;
  const number = theirs ? supplierPaperNameSql("d", numberColumn) : `d.${numberColumn}`;
  return {
    scope,
    table,
    joins: `${partyJoin(party)}
      LEFT JOIN ${side}_quotes q ON q.id = d.${side}_quote_id
      LEFT JOIN ${side}_orders o ON o.id = d.${side}_order_id
      LEFT JOIN ${side}_invoices i ON i.id = d.${side}_invoice_id
      LEFT JOIN inventory_locations l ON l.id = d.location_id AND ${USES_LOCATIONS_SQL}`,
    columns: { id: "d.id", number, partyId: "p.id", partyName: "p.name", date: "d.date", linkedTo: linked, locationCode: "l.code", reference: theirs ? `d.${numberColumn}` : "d.reference", status: "d.document_status", canBeInvoiced: canBeInvoiced(side === "sales" ? SALES_FULFILMENT : PURCHASE_FULFILMENT, "d") },
    search: [`d.${numberColumn}`, "p.name", linked, "l.code", "d.reference", "d.subject"],
    filters: { status: "d.document_status = ?", [party.filter]: "p.name = ?", from: "d.date >= ?", to: "d.date <= ?" },
    sort: {
      [numberColumn]: number,
      [`${party.filter === "customerId" ? "customer" : "supplier"}_name`]: name("p.name"),
      date: "d.date",
      linked_to: linked,
      location_code: text("l.code"),
      reference: text(theirs ? `d.${numberColumn}` : "d.reference"),
      document_status: "d.document_status",
    },
    orderBy: "d.date DESC, d.created_at DESC, d.rowid DESC",
    options: { parties: partyOptions(table, party, true) },
    customFieldEntity: entity,
  };
}

/**
 * Every posted entry, and the drafts of entries made by hand. Whoever may not
 * see what each person earns gets the payroll of a day as one entry.
 */
const journalEntries = (pay: boolean) => `(
  SELECT je.id, je.entry_number, je.date, je.source_type, CASE WHEN mj.id IS NULL THEN je.description ELSE ${manualJournalWordsSql("mj")} END AS description, COALESCE(mj.document_status, 'posted') AS status, mj.id AS manual_journal_id
  FROM journal_entries je LEFT JOIN manual_journals mj ON je.source_type = 'manual_journal' AND mj.id = je.source_id
  WHERE je.status = 'posted'${pay ? "" : ` AND NOT ${payrollSourceSql("je.source_type")}
  UNION ALL
  SELECT '${PAYROLL_DAY}-' || date, '', date, '${PAYROLL_DAY}', '', 'posted', NULL FROM journal_entries WHERE status = 'posted' AND ${payrollSourceSql("source_type")} GROUP BY date`}
  UNION ALL
  SELECT id, journal_number, date, 'manual_journal', COALESCE(narration, ''), 'draft', id FROM manual_journals WHERE document_status = 'draft'
)`;
const journalAmount = (side: "debit" | "credit") => `COALESCE(CASE WHEN d.status = 'draft'
  THEN (SELECT SUM(l.${side}_minor) FROM manual_journal_lines l WHERE l.manual_journal_id = d.id)
  WHEN d.source_type = '${PAYROLL_DAY}' THEN (SELECT SUM(l.${side}_minor) FROM journal_entries e INNER JOIN journal_lines l ON l.journal_entry_id = e.id
    WHERE e.date = d.date AND e.status = 'posted' AND ${payrollSourceSql("e.source_type")})
  ELSE (SELECT SUM(l.${side}_minor) FROM journal_lines l WHERE l.journal_entry_id = d.id) END, 0)`;

const journalList: DocumentListSource<JournalEntryRow> = {
  scope: "accounting",
  table: (may) => journalEntries(may("payroll")),
  joins: "INNER JOIN source ON source.type = d.source_type",
  // The source's name is worked out in code, and searched and listed by it.
  lookup: (sqlite, may) => {
    const used = sqlite.prepare("SELECT DISTINCT source_type FROM journal_entries UNION SELECT 'manual_journal' FROM manual_journals").pluck().all() as string[];
    const types = [...new Set(used.map((type) => (isPayrollSource(type) && !may("payroll") ? PAYROLL_DAY : type)))].map((type) => [type, journalSourceLabel(type)]);
    return { sql: "WITH source AS MATERIALIZED (SELECT CAST(value ->> 0 AS TEXT) AS type, value ->> 1 AS label FROM json_each(?))", params: [JSON.stringify(types)] };
  },
  columns: {
    id: "d.id", entry_number: "d.entry_number", date: "d.date", source_type: "d.source_type", description: "d.description",
    debit_minor: journalAmount("debit"), credit_minor: journalAmount("credit"), status: "d.status", manual_journal_id: "d.manual_journal_id",
  },
  search: ["d.entry_number", "d.description", "source.label"],
  filters: { type: "d.source_type = ?", from: "d.date >= ?", to: "d.date <= ?" },
  sort: {
    entry_number: "d.entry_number", date: "d.date", source_type: "source.label", description: name("d.description"),
    debit_minor: journalAmount("debit"), credit_minor: journalAmount("credit"), status: "d.status",
  },
  orderBy: "d.date DESC, d.entry_number DESC, d.id DESC",
  // Drafts are not in the ledger.
  totals: { counted: () => "d.status <> 'draft'", amounts: { debit: journalAmount("debit"), credit: journalAmount("credit") } },
  options: { sources: "SELECT type AS value, label FROM source ORDER BY label COLLATE NOCASE" },
};

/** A document of the Receipts or Payments list. */
export type MoneyDocumentRow = {
  id: string;
  /** Whose money it is: a customer's receipt or refund, a supplier's payment or refund, or other money in or out. */
  kind: "customer" | "supplier" | "other";
  number: string;
  /** Null on other money: that has a name at most. */
  partyId: string | null;
  partyName: string | null;
  description: string | null;
  date: string;
  /** The page of the bank account, for people with Banking. */
  bankAccountId: string | null;
  bankAccountName: string;
  reference: string | null;
  amountMinor: number;
  baseMinor: number;
  currencyCode: string;
  currencyMinorUnit: number;
  status: "draft" | "pending_approval" | "posted" | "void";
};

const settlementArm = (kind: "customer" | "supplier", table: string, numberColumn: string) => `
  SELECT m.id, '${kind}' AS kind, m.${numberColumn} AS number, m.${kind}_id AS party_id, p.name AS party_name, m.description, m.date, m.bank_account_id AS ledger_id,
    m.reference, m.amount_minor, m.base_amount_minor, m.currency_code, m.document_status, m.created_at, m.rowid AS position
  FROM ${table} m INNER JOIN ${kind}s p ON p.id = m.${kind}_id`;
const otherArm = (type: "money_in" | "money_out", onlyMadeBy?: string) => `
  SELECT m.id, 'other' AS kind, m.transaction_number AS number, NULL AS party_id, m.contact_name AS party_name, m.description, m.date, b.ledger_account_id AS ledger_id,
    m.reference, m.total_minor AS amount_minor, m.base_total_minor AS base_amount_minor, b.currency_code, m.document_status, m.created_at, m.rowid AS position
  FROM bank_transactions m INNER JOIN bank_accounts b ON b.id = m.bank_account_id WHERE m.type = '${type}'${onlyMadeBy ? ` AND m.created_by = '${onlyMadeBy.replaceAll("'", "''")}'` : ""}`;

/**
 * The Receipts and Payments lists: one line for every document that brought
 * money in or took it out, of the kinds the person's modules let them see. An
 * edit or void is the document's own, so a row only says which kind it is.
 */
function moneyList({ customer, supplier, other, entity, ids }: {
  customer: [table: string, numberColumn: string];
  supplier: [table: string, numberColumn: string];
  other: "money_in" | "money_out";
  /** The kind that has custom fields. */
  entity: CustomFieldEntityType;
  /** Column ids from when each list held one kind, kept for saved columns and links. */
  ids: { number: string; party: string };
}): DocumentListSource<MoneyDocumentRow> {
  // Other money is called by what it was for (`otherMoneyName`).
  const party = "COALESCE(CASE WHEN d.kind = 'other' THEN NULLIF(TRIM(d.description), '') END, d.party_name, '')";
  const account = "COALESCE(ba.name, a.name)";
  return {
    scope: "payments",
    table: (may, userId) => `(${[
      may("sales") && settlementArm("customer", ...customer),
      may("purchases") && settlementArm("supplier", ...supplier),
      may("banking") ? otherArm(other) : other === "money_out" && may("purchases") && otherArm(other, userId),
    ].filter(Boolean).join(" UNION ALL ")})`,
    joins: `INNER JOIN accounts a ON a.id = d.ledger_id LEFT JOIN bank_accounts ba ON ba.ledger_account_id = d.ledger_id ${CURRENCY_JOIN}`,
    columns: {
      id: "d.id", kind: "d.kind", number: "d.number", partyId: "d.party_id", partyName: "d.party_name", description: "d.description", date: "d.date",
      bankAccountId: "CASE WHEN ba.is_owner = 0 THEN ba.id END", bankAccountName: account, reference: "d.reference", amountMinor: "d.amount_minor", baseMinor: "d.base_amount_minor",
      currencyCode: "d.currency_code", currencyMinorUnit: "cur.minor_unit", status: "d.document_status",
    },
    search: ["d.number", "d.party_name", "d.description", account, "d.reference"],
    filters: { status: "d.document_status = ?", type: "d.kind = ?", from: "d.date >= ?", to: "d.date <= ?" },
    sort: {
      [ids.number]: "d.number", [ids.party]: name(party), kind: "d.kind", date: "d.date", bank_account_name: name(account), reference: text("d.reference"),
      amount_minor: "d.amount_minor", base_amount_minor: "d.base_amount_minor", document_status: "d.document_status",
    },
    orderBy: "d.date DESC, d.created_at DESC, d.position DESC, d.id",
    currency: CURRENCY,
    totals: {
      counted: (filtered) => (filtered === "void" ? "1" : "d.document_status <> 'void'"),
      amounts: { total: "d.amount_minor", base: "d.base_amount_minor" },
      counts: { posted: "d.document_status = 'posted'" },
    },
    options: {},
    customFieldEntity: entity,
  };
}

const quote = { noun: "quote", date: "quote_date", expected: "expiry_date", status: "document_status", statusColumn: "documentStatus", notTotalled: ["draft", "cancelled", "superseded", "rejected"], counted: ["accepted"], parent: "quote_id" } as const;
const order = { noun: "order", notTotalled: ["draft", "pending_approval", "cancelled", "superseded"] } as const;
const proforma = { noun: "proforma", date: "proforma_date", expected: "expiry_date", status: "document_status", statusColumn: "documentStatus", notTotalled: ["cancelled"], parent: "proforma_id" } as const;

export const DOCUMENT_LISTS = {
  "sales-quote": tradeList({ ...quote, scope: "sales", table: "sales_quotes", lines: "sales_quote_lines", quotes: SALES_ORDER_SIDE, party: CUSTOMER, entity: "sales_quote" }),
  "purchase-quote": tradeList({ ...quote, scope: "purchases", table: "purchase_quotes", lines: "purchase_quote_lines", theirs: true, quotes: PURCHASE_ORDER_SIDE, party: SUPPLIER, entity: "purchase_quote" }),
  "sales-order": tradeList({
    ...order, scope: "sales", table: "sales_orders", lines: "sales_order_lines", parent: "order_id", party: CUSTOMER, entity: "sales_order",
    date: "order_date", expected: "delivery_date", status: "document_status", statusColumn: "documentStatus", counted: ["active", "draft"], orders: SALES_ORDER_SIDE,
  }),
  "purchase-order": tradeList({
    ...order, scope: "purchases", table: "purchase_orders", lines: "purchase_order_lines", parent: "purchase_order_id", party: SUPPLIER, entity: "purchase_order",
    date: "date", expected: "expected_date", status: "status", statusColumn: "status", counted: ["issued", "draft"], orders: PURCHASE_ORDER_SIDE,
  }),
  "sales-proforma": tradeList({
    ...proforma, scope: "sales", table: "sales_proformas", lines: "sales_proforma_lines", party: CUSTOMER, entity: "sales_proforma",
    proforma: { order: "sales_order", invoice: "sales_invoice", invoiceName: shownNumberSql("i.invoice_number") },
  }),
  "purchase-proforma": tradeList({
    ...proforma, scope: "purchases", table: "purchase_proformas", lines: "purchase_proforma_lines", party: SUPPLIER, entity: "purchase_proforma",
    proforma: { order: "purchase_order", invoice: "purchase_invoice", invoiceName: purchaseDocumentNameSql("i") },
    theirs: true,
  }),
  "sales-credit-note": noteList({
    scope: "sales", table: "sales_credit_notes", lines: "sales_credit_note_lines", parent: "credit_note_id", noun: "credit_note", party: CUSTOMER, date: "date",
    ids: { total: "total_minor", status: "document_status" }, invoice: { column: "source_invoice_id" }, entity: "sales_credit_note",
  }),
  "debit-note": noteList({
    scope: "purchases", table: "debit_notes", lines: "debit_note_lines", parent: "debit_note_id", noun: "debit_note", party: SUPPLIER, date: "debit_note_date",
    ids: { total: "total", status: "status" }, entity: "debit_note",
  }),
  "delivery-note": stockList({
    scope: "delivery-notes", table: "delivery_notes", numberColumn: "delivery_number", party: CUSTOMER,
    side: "sales", invoiceName: shownNumberSql("i.invoice_number"), entity: "delivery_note",
  }),
  "goods-receipt": stockList({
    scope: "goods-receipts", table: "goods_receipts", numberColumn: "receipt_number", party: SUPPLIER,
    side: "purchase", theirs: true, invoiceName: purchaseDocumentNameSql("i"), entity: "goods_receipt",
  }),
  receipts: moneyList({
    customer: ["receipts", "receipt_number"], supplier: ["supplier_refunds", "refund_number"], other: "money_in", entity: "receipt",
    ids: { number: "receipt_number", party: "customer_name" },
  }),
  payments: moneyList({
    customer: ["customer_refunds", "refund_number"], supplier: ["supplier_payments", "payment_number"], other: "money_out", entity: "supplier_payment",
    ids: { number: "payment_number", party: "supplier_name" },
  }),
  journal: journalList,
  ...PAYROLL_LISTS,
} as const;

export type DocumentListKind = keyof typeof DOCUMENT_LISTS;
type RowOf<Kind extends DocumentListKind> = (typeof DOCUMENT_LISTS)[Kind] extends DocumentListSource<infer Row> ? Row : never;

/** A page of one list, or all its matching rows; needs view on the list's module. */
export function listDocuments<Kind extends DocumentListKind>(kind: Kind, businessId: string, userId: string, query: DocumentListQuery = {}, options: { all?: boolean } = {}) {
  // An invoicing filter that is not one of the choices is no filter.
  const invoicing = INVOICING_STATUSES.find((status) => status === query.invoicing);
  return queryDocumentList(DOCUMENT_LISTS[kind] as unknown as DocumentListSource<RowOf<Kind>>, businessId, userId, { ...query, invoicing, pageSize: sanitizePageSize(query.pageSize ?? 50) }, options);
}

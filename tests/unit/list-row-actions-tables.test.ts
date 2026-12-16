import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { PermissionsProvider } from "../../src/components/permissions-provider";
import { TooltipProvider } from "../../src/components/ui/tooltip";
import { RowActiveMenuItem } from "../../src/components/batch/row-active-menu-item";
import { InvoiceListTable, type InvoiceListRow, type InvoiceListTableConfig } from "../../src/components/documents/invoice-list-table";
import type { ModuleCapabilities } from "../../src/core/permissions/module-access";
import type { EInvoiceStatus } from "../../src/modules/einvoicing/outbox/document-service";
import { eInvoiceLocksSource } from "../../src/modules/einvoicing/ui/status";
import { StockDocumentRowActions } from "../../src/modules/inventory/stock-document-actions-ui";
import { InventoryLocationRowActions } from "../../src/modules/inventory/inventory-location-row-actions";
import { InventoryItemRowActions } from "../../src/modules/inventory/inventory-item-row-actions";
import { CreditNoteTable } from "../../src/modules/sales-credit-notes/credit-note-table";
import { SalesQuoteTable } from "../../src/modules/sales-quotes/quote-table";
import { PurchaseOrderTable } from "../../src/modules/purchase-orders/purchase-order-table";
import { PartyTable, type PartyTableRow } from "../../src/modules/shared/party-table";

type Access = {
  readOnly?: boolean;
  isAdministrator?: boolean;
  /** A role's own module rights (with `isAdministrator: false`). */
  capabilities?: Partial<ModuleCapabilities>;
  /** The page the list is on: a role's rights are checked against its module. */
  pathname?: string;
  /** The list's URL query (filters), e.g. "status=superseded". */
  search?: string;
};

const noopRouter = { push() {}, replace() {}, refresh() {}, prefetch() {}, back() {}, forward() {}, hmrRefresh() {} } as unknown as AppRouterInstance;

/** Renders like a business page would: router, URL state, pathname, permissions and tooltips. */
function render(node: ReactNode, access: Access = {}) {
  const provider: Parameters<typeof PermissionsProvider>[0] = {
    capabilities: (access.capabilities ?? {}) as ModuleCapabilities,
    isAdministrator: access.isAdministrator ?? true,
    readOnly: access.readOnly ?? false,
    children: createElement(TooltipProvider, null, node),
  };
  return renderToStaticMarkup(
    createElement(
      AppRouterContext.Provider,
      { value: noopRouter },
      createElement(
        PathnameContext.Provider,
        // Off a business page an administrator may do everything; a role needs the page to find its module.
        { value: access.isAdministrator === false ? (access.pathname ?? null) : null },
        createElement(NuqsTestingAdapter, { searchParams: access.search ?? "" } as Parameters<typeof NuqsTestingAdapter>[0], createElement(PermissionsProvider, provider)),
      ),
    ),
  );
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Each body row of the table's markup as its cells' inner HTML. */
function bodyRows(html: string): string[][] {
  const body = html.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/)?.[1];
  assert.ok(body, "the table has a body");
  return [...body.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(([, row]) => [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(([, cell]) => cell));
}

/**
 * The row-actions cell of the row for `label`. Also checks the layout every
 * data table shares: tick box (on lists with batch actions), then the
 * actions, then the record's own link.
 */
function actionsCell(html: string, label: string, href: string, { tickBox = true }: { tickBox?: boolean } = {}): string {
  const at = tickBox ? 1 : 0;
  const row = bodyRows(html).find((cells) => cells[at + 1]?.includes(`>${label}</a>`));
  assert.ok(row, `a row for ${label}`);
  if (tickBox) assert.match(row[0], /role="checkbox"/, `${label}: tick box first`);
  assert.match(row[at + 1], new RegExp(`^(<div[^>]*>)?<a[^>]*href="${escape(href)}">${escape(label)}</a>`), `${label}: the record's link comes right after the actions`);
  return row[at];
}

/** The pencil (a link to the edit page) then the "⋯" menu. */
function assertEditable(cell: string, label: string, editHref: string) {
  assert.match(cell, new RegExp(`^<div[^>]*data-no-row-click="true"><a[^>]*aria-label="Edit ${escape(label)}"[^>]*href="${escape(editHref)}"`), `${label}: pencil first`);
  assert.match(cell, new RegExp(`</a><button[^>]*aria-label="Actions for ${escape(label)}"`), `${label}: ⋯ right after the pencil`);
}

/** No pencil, its slot kept empty so the "⋯" lines up with editable rows. */
function assertLocked(cell: string, label: string) {
  assert.doesNotMatch(cell, /aria-label="Edit /, `${label}: no pencil`);
  assert.match(
    cell,
    new RegExp(`^<div[^>]*data-no-row-click="true"><span class="size-7" aria-hidden="true"></span><button[^>]*aria-label="Actions for ${escape(label)}"`),
    `${label}: empty pencil slot, then ⋯`,
  );
}

/** A user who may not edit: no pencil and no empty slot in front of the "⋯" (or nothing at all). */
function assertNoEditRights(cell: string, label: string, { menu }: { menu: boolean }) {
  assert.doesNotMatch(cell, /aria-label="Edit |<span class="size-7" aria-hidden="true"><\/span><button/, `${label}: no pencil, no slot`);
  if (menu) assert.match(cell, new RegExp(`^<div[^>]*data-no-row-click="true"><button[^>]*aria-label="Actions for ${escape(label)}"`), `${label}: ⋯ only`);
  else assert.equal(cell, "", `${label}: empty cell`);
}

const stockRow = (documentStatus: string) =>
  createElement(StockDocumentRowActions, {
    number: "DN-0007",
    documentStatus,
    editHref: "/b/x/sales/delivery-notes/d1/edit",
    pdfHref: "/api/businesses/x/documents/delivery-note/d1/pdf",
  });

test("Stock document rows: pencil only on drafts, locked rows keep its slot, PDF stays in the menu", () => {
  const draft = render(stockRow("draft"));
  assert.match(draft, /<a[^>]*aria-label="Edit DN-0007"[^>]*href="\/b\/x\/sales\/delivery-notes\/d1\/edit"/);
  assert.match(draft, /aria-label="Actions for DN-0007"/);
  assert.ok(draft.indexOf("Edit DN-0007") < draft.indexOf("Actions for DN-0007"), "pencil comes before ⋯");

  for (const status of ["posted", "void"]) {
    const locked = render(stockRow(status));
    assert.doesNotMatch(locked, /Edit DN-0007/, `${status}: no pencil`);
    assert.match(locked, /^<div[^>]*data-no-row-click="true"><span class="size-7" aria-hidden="true"><\/span>/, `${status}: empty pencil slot`);
    assert.match(locked, /Actions for DN-0007/, `${status}: menu still offers the PDF`);
  }

  // A read-only account can still download (export) but never edit, so no slot either.
  const readOnly = render(stockRow("draft"), { readOnly: true });
  assert.doesNotMatch(readOnly, /Edit DN-0007|size-7" aria-hidden/);
  assert.match(readOnly, /Actions for DN-0007/);
});

test("Inventory rows: Edit is the pencil, never a ⋯ item; nothing for read-only users without a menu", () => {
  const location = render(createElement(InventoryLocationRowActions, { businessId: "x", locationId: "l1", locationName: "Main store" }));
  assert.match(location, /<a[^>]*aria-label="Edit Main store"[^>]*href="\/b\/x\/inventory\/locations\/l1\/edit"/);
  assert.doesNotMatch(location, /Actions for/);
  assert.equal(render(createElement(InventoryLocationRowActions, { businessId: "x", locationId: "l1", locationName: "Main store" }), { readOnly: true }), "");

  const item = render(createElement(InventoryItemRowActions, { businessId: "x", itemId: "i1", itemName: "Widget" }));
  assert.match(item, /aria-label="Edit Widget"/);
  assert.match(item, /aria-label="Actions for Widget"/);
});

test("Data-table lists put row actions first and keep Edit out of the ⋯ menu", () => {
  const root = process.cwd();
  for (const file of [
    "src/components/documents/note-document-table.tsx",
    "src/components/documents/settlement-document-actions.tsx",
    "src/modules/inventory/inventory-item-row-actions.tsx",
    "src/modules/inventory/inventory-location-row-actions.tsx",
    "src/modules/inventory/stock-document-actions-ui.tsx",
    "src/modules/banking/bank-account-row-actions.tsx",
    "src/modules/banking/cheque-actions.tsx",
    "src/modules/projects/project-table.tsx",
    "src/modules/payroll/employee-table.tsx",
    "src/modules/payroll/payslip-table.tsx",
    "src/app/b/[businessId]/payroll/items/items-client.tsx",
  ]) {
    const source = readFileSync(path.join(root, file), "utf8");
    assert.match(source, /<ListRowActions\s+placement="start"/, `${file} uses ListRowActions at the start of the row`);
    assert.doesNotMatch(source, /FileEdit/, `${file} has no Edit menu item`);
  }
  // The actions column comes before the record's number/name column.
  for (const file of [
    "src/components/documents/note-document-table.tsx",
    "src/modules/shared/settlement-document-table.tsx",
    "src/modules/inventory/inventory-item-table.tsx",
    "src/modules/inventory/inventory-location-table.tsx",
    "src/modules/inventory/stock-document-table.tsx",
    "src/components/documents/trade-document-table.tsx",
    "src/modules/shared/party-table.tsx",
    "src/modules/banking/bank-account-table.tsx",
    "src/modules/projects/project-table.tsx",
    "src/modules/payroll/employee-table.tsx",
    "src/modules/payroll/payslip-table.tsx",
    "src/app/b/[businessId]/payroll/items/items-client.tsx",
    "src/app/b/[businessId]/banking/pdcs/pdcs-client.tsx",
  ]) {
    const source = readFileSync(path.join(root, file), "utf8");
    const actions = source.indexOf('id: "actions"');
    const firstData = source.search(/enableHiding: false,\n\s*(cell|meta: \{ wrap)/);
    assert.ok(actions > 0, `${file} has an actions column`);
    assert.ok(firstData > 0, `${file}: its number/name column was found`);
    assert.ok(actions < firstData, `${file}: actions column comes first`);
  }
});

// ── Sales invoices and purchase bills ─────────────────────────────────────

const INVOICE_CONFIG: InvoiceListTableConfig = {
  party: "customer",
  basePath: "/sales/invoices",
  storageKey: "sales-invoices",
  pdfKind: "sales-invoice",
  zipFilePrefix: "invoices",
  noun: { one: "invoice", many: "invoices", title: "Invoice" },
  listName: "invoices",
  minWidth: "min-w-table-md",
  noResultsMessage: "No invoices",
  columns: {
    number: { id: "invoice_number", header: "Invoice" },
    party: { id: "customer_name", header: "Customer" },
    date: { id: "invoice_date", header: "Date" },
    due: { id: "due_date", header: "Due" },
    total: { id: "total_minor", header: "Total" },
    balance: { id: "balance_minor", header: "Balance" },
    payment: { id: "payment_status", header: "Payment" },
    document: { id: "document_status", header: "Status" },
  },
  renderPaymentStatus: (status) => status ?? "",
  renderDocumentStatus: (status) => status,
  statusFilterLabel: (token) => token,
  payment: { kind: "receipt", label: "Record receipt" },
  totals: { totalLabel: "Total", balanceLabel: "Balance", overdueValue: (count) => String(count) },
  postedToast: (count) => `Posted ${count}`,
  voidDialog: { title: "Void", description: "", confirmLabel: "Void", itemLabel: "invoice" },
  deleteDialog: { title: "Delete", description: "", itemLabel: "invoice" },
  actions: {
    post: async () => ({ successCount: 0, failedCount: 0, errors: [] }),
    void: async () => ({ successCount: 0, failedCount: 0, errors: [] }),
    delete: async () => ({ successCount: 0, failedCount: 0, errors: [] }),
  },
};

const invoice = (id: string, documentStatus: string, totalMinor: number, balanceMinor: number): InvoiceListRow => ({
  id,
  number: id.toUpperCase(),
  partyName: "Acme Trading LLC",
  date: "2026-11-01",
  dueDate: "2026-12-01",
  totalMinor,
  balanceMinor,
  currencyCode: "AED",
  currencyMinorUnit: 2,
  documentStatus,
  paymentStatus: documentStatus === "posted" ? (balanceMinor === 0 ? "paid" : balanceMinor < totalMinor ? "partially_paid" : "unpaid") : null,
});

const INVOICES: InvoiceListRow[] = [
  invoice("inv-draft", "draft", 105_000, 105_000),
  // A draft's balance is not settled yet; a stale value must not lock it.
  invoice("inv-draft-odd", "draft", 105_000, 0),
  invoice("inv-unpaid", "posted", 105_000, 105_000),
  invoice("inv-zero", "posted", 0, 0),
  invoice("inv-partial", "posted", 105_000, 5_000),
  invoice("inv-paid", "posted", 105_000, 0),
  invoice("inv-void", "void", 105_000, 105_000),
  invoice("inv-pending", "pending_approval", 105_000, 105_000),
  invoice("inv-submitted", "posted", 105_000, 105_000),
  invoice("inv-rejected", "posted", 105_000, 105_000),
];

/** E-invoice states as the sales invoice list passes them (see `isEditLocked` in invoice-table.tsx). */
const INVOICE_EINVOICE: Record<string, EInvoiceStatus> = { "inv-submitted": "Submitted", "inv-rejected": "Rejected", "inv-unpaid": "Ready" };

function invoiceList(access: Access = {}) {
  return render(
    createElement(InvoiceListTable, {
      businessId: "x",
      rows: INVOICES,
      config: INVOICE_CONFIG,
      summary: { unfilteredTotal: INVOICES.length, filteredTotal: INVOICES.length, overdueCount: 0, currencyTotals: [] },
      isEditLocked: (row: InvoiceListRow) => eInvoiceLocksSource(INVOICE_EINVOICE[row.id]),
    }),
    { pathname: "/b/x/sales/invoices", ...access },
  );
}

const invoiceCell = (html: string, id: string) => actionsCell(html, id.toUpperCase(), `/b/x/sales/invoices/${id}`);

test("Invoice list: pencil on drafts and unpaid posted invoices only", () => {
  const html = invoiceList();
  for (const id of ["inv-draft", "inv-draft-odd", "inv-unpaid", "inv-zero", "inv-rejected"]) {
    assertEditable(invoiceCell(html, id), id.toUpperCase(), `/b/x/sales/invoices/${id}/edit`);
  }
  for (const id of ["inv-void", "inv-pending", "inv-partial", "inv-paid", "inv-submitted"]) {
    assertLocked(invoiceCell(html, id), id.toUpperCase());
  }
});

test("Invoice list: isEditLocked alone locks an otherwise editable row", () => {
  const html = render(
    createElement(InvoiceListTable, {
      businessId: "x",
      rows: [invoice("inv-a", "draft", 100, 100), invoice("inv-b", "draft", 100, 100)],
      config: INVOICE_CONFIG,
      summary: { unfilteredTotal: 2, filteredTotal: 2, overdueCount: 0, currencyTotals: [] },
      isEditLocked: (row: InvoiceListRow) => row.id === "inv-b",
    }),
    { pathname: "/b/x/sales/invoices" },
  );
  assertEditable(invoiceCell(html, "inv-a"), "INV-A", "/b/x/sales/invoices/inv-a/edit");
  assertLocked(invoiceCell(html, "inv-b"), "INV-B");
});

test("Invoice list: no pencil and no empty slot for users who may not edit", () => {
  // Read-only account: view and export, so the ⋯ (Download PDF) stays.
  const readOnly = invoiceList({ readOnly: true });
  for (const row of INVOICES) assertNoEditRights(invoiceCell(readOnly, row.id), row.number, { menu: true });

  // A role with view + export on Sales.
  const viewer = invoiceList({ isAdministrator: false, capabilities: { sales: ["view", "export"] } });
  for (const row of INVOICES) assertNoEditRights(invoiceCell(viewer, row.id), row.number, { menu: true });

  // View only: nothing left to show in the cell (not even a reserved ⋯ slot).
  const viewOnly = invoiceList({ isAdministrator: false, capabilities: { sales: ["view"] } });
  for (const row of INVOICES) assertNoEditRights(invoiceCell(viewOnly, row.id), row.number, { menu: false });

  // Edit without export: pencil where editable, and the reserved ⋯ slot keeps the column even.
  const editor = invoiceList({ isAdministrator: false, capabilities: { sales: ["view", "edit"] } });
  assert.match(invoiceCell(editor, "inv-draft"), /aria-label="Edit INV-DRAFT"[\s\S]*<\/a><span class="size-7" aria-hidden="true"><\/span><\/div>$/);
  assert.equal(invoiceCell(editor, "inv-void"), "", "locked and no menu: nothing to line up with");
});

// ── Quotes, orders and pro formas ─────────────────────────────────────────

const tradeDoc = (id: string, status: string) => ({
  id,
  partyId: "c1",
  date: "2026-11-01",
  expected_date: null,
  total_minor: 52_500,
  currency_code: "AED",
  currency_minor_unit: 2,
  projectIds: [],
  projectNames: [],
  number: id.toUpperCase(),
  status,
});

test("Quote list: pencil hidden for every locked status (accepted, rejected, cancelled, superseded)", () => {
  const statuses = ["draft", "sent", "accepted", "rejected", "cancelled", "superseded"] as const;
  const quotes = statuses.map((status) => {
    const doc = tradeDoc(`q-${status}`, status);
    return { ...doc, quote_number: doc.number, customer_id: doc.partyId, customer_name: "Acme Trading LLC", expected_date: null, documentStatus: status };
  });
  // Superseded revisions only list when filtered to.
  const list = (status: string, access: Access = {}) =>
    render(createElement(SalesQuoteTable, { businessId: "x", quotes }), { pathname: "/b/x/sales/quotes", search: status === "superseded" ? "status=superseded" : "", ...access });
  const cell = (status: string, access: Access = {}) => actionsCell(list(status, access), `Q-${status.toUpperCase()}`, `/b/x/sales/quotes/q-${status}`);
  assertEditable(cell("draft"), "Q-DRAFT", "/b/x/sales/quotes/q-draft/edit");
  assertEditable(cell("sent"), "Q-SENT", "/b/x/sales/quotes/q-sent/edit");
  for (const status of ["accepted", "rejected", "cancelled", "superseded"]) assertLocked(cell(status), `Q-${status.toUpperCase()}`);

  for (const status of statuses) assertNoEditRights(cell(status, { readOnly: true }), `Q-${status.toUpperCase()}`, { menu: true });
});

test("Purchase order list: pending approval is locked; a revision badge stays beside the number", () => {
  const orders = (["draft", "pending_approval", "cancelled"] as const).map((status, index) => {
    const doc = tradeDoc(`po-${status.replace("_", "-")}`, status);
    return { ...doc, status, order_number: doc.number, revision_number: index === 0 ? 2 : 0, supplier_id: "s1", supplier_name: "Gulf Supplies FZE", expected_date: null };
  });
  const html = render(createElement(PurchaseOrderTable, { businessId: "x", orders }), { pathname: "/b/x/purchases/orders" });
  const draft = bodyRows(html).find((cells) => cells[2]?.includes(">PO-DRAFT</a>"));
  assert.ok(draft);
  assert.match(draft[2], /Rev 2/);
  assertEditable(actionsCell(html, "PO-DRAFT", "/b/x/purchases/orders/po-draft"), "PO-DRAFT", "/b/x/purchases/orders/po-draft/edit");
  assertLocked(actionsCell(html, "PO-PENDING-APPROVAL", "/b/x/purchases/orders/po-pending-approval"), "PO-PENDING-APPROVAL");
  assertLocked(actionsCell(html, "PO-CANCELLED", "/b/x/purchases/orders/po-cancelled"), "PO-CANCELLED");
});

// ── Credit and debit notes ────────────────────────────────────────────────

const creditNote = (id: string, status: string) => ({
  id,
  credit_note_number: id.toUpperCase(),
  customer_name: "Acme Trading LLC",
  source_invoice_id: "inv-1",
  invoice_number: "INV-1",
  date: "2026-11-15",
  total_minor: 10_500,
  currency_code: "AED",
  currency_minor_unit: 2,
  document_status: status as "posted",
  projectIds: [],
  projectNames: [],
});

test("Credit note list: pencil hidden for void notes and for notes whose e-invoice locks them", () => {
  const creditNotes = [
    creditNote("cn-posted", "posted"),
    creditNote("cn-void", "void"),
    creditNote("cn-queued", "posted"),
    creditNote("cn-submitted", "posted"),
    creditNote("cn-accepted", "posted"),
    creditNote("cn-ready", "posted"),
    creditNote("cn-rejected", "posted"),
  ];
  const eInvoiceStatuses: Record<string, EInvoiceStatus> = {
    "cn-queued": "Queued",
    "cn-submitted": "Submitted",
    "cn-accepted": "Accepted",
    "cn-ready": "Ready",
    "cn-rejected": "Rejected",
  };
  const html = render(createElement(CreditNoteTable, { businessId: "x", creditNotes, eInvoiceStatuses }), { pathname: "/b/x/sales/credit-notes" });
  // Notes have no batch actions, so no tick box: the actions cell comes first.
  const cell = (id: string) => actionsCell(html, id.toUpperCase(), `/b/x/sales/credit-notes/${id}`, { tickBox: false });
  for (const id of ["cn-posted", "cn-ready", "cn-rejected"]) assertEditable(cell(id), id.toUpperCase(), `/b/x/sales/credit-notes/${id}/edit`);
  for (const id of ["cn-void", "cn-queued", "cn-submitted", "cn-accepted"]) assertLocked(cell(id), id.toUpperCase());

  // E-invoicing off (no statuses): only void locks.
  const plain = render(createElement(CreditNoteTable, { businessId: "x", creditNotes }), { pathname: "/b/x/sales/credit-notes" });
  assertEditable(actionsCell(plain, "CN-SUBMITTED", "/b/x/sales/credit-notes/cn-submitted", { tickBox: false }), "CN-SUBMITTED", "/b/x/sales/credit-notes/cn-submitted/edit");
  assertLocked(actionsCell(plain, "CN-VOID", "/b/x/sales/credit-notes/cn-void", { tickBox: false }), "CN-VOID");

  // The ⋯ keeps "View invoice" for a role without export, so it shows without a pencil or slot.
  const viewer = render(createElement(CreditNoteTable, { businessId: "x", creditNotes, eInvoiceStatuses }), {
    pathname: "/b/x/sales/credit-notes",
    isAdministrator: false,
    capabilities: { sales: ["view"] },
  });
  for (const note of creditNotes) assertNoEditRights(actionsCell(viewer, note.credit_note_number, `/b/x/sales/credit-notes/${note.id}`, { tickBox: false }), note.credit_note_number, { menu: true });
});

// ── Customers and suppliers ───────────────────────────────────────────────

const PARTIES: PartyTableRow[] = [
  { id: "c-active", name: "Acme Trading LLC", email: "accounts@acme.example", isActive: true },
  { id: "c-inactive", name: "Old Co & Sons", email: null, isActive: false },
];

function partyList(access: Access = {}) {
  return render(
    createElement(PartyTable<PartyTableRow>, {
      businessId: "x",
      rows: PARTIES,
      config: { noun: "customer", plural: "customers", setActive: async () => ({ successCount: 0, failedCount: 0, errors: [] }) },
      extraColumns: [],
      summary: { unfilteredTotal: 2, filteredTotal: 2, activeCount: 1 },
    }),
    { pathname: "/b/x/customers", ...access },
  );
}

test("Customer list: pencil and ⋯ on every row, active or not", () => {
  const html = partyList();
  // React escapes "&" in text and attributes.
  assertEditable(actionsCell(html, "Acme Trading LLC", "/b/x/customers/c-active"), "Acme Trading LLC", "/b/x/customers/c-active/edit");
  assertEditable(actionsCell(html, "Old Co &amp; Sons", "/b/x/customers/c-inactive"), "Old Co &amp; Sons", "/b/x/customers/c-inactive/edit");

  for (const access of [{ readOnly: true }, { isAdministrator: false, capabilities: { sales: ["view"] } }] as Access[]) {
    const html = partyList(access);
    // The ⋯ keeps Statement for everyone who can see the list.
    assertNoEditRights(actionsCell(html, "Acme Trading LLC", "/b/x/customers/c-active"), "Acme Trading LLC", { menu: true });
    assertNoEditRights(actionsCell(html, "Old Co &amp; Sons", "/b/x/customers/c-inactive"), "Old Co &amp; Sons", { menu: true });
  }
});

test("Customer list: the ⋯ offers Deactivate or Activate, never Edit", () => {
  // The ⋯ content only renders once opened, so render the same item in an open menu.
  const openMenu = (active: boolean, access: Access = {}) =>
    render(
      createElement(
        Dropdown.Root,
        { open: true, modal: false },
        createElement(Dropdown.Trigger, null, "⋯"),
        createElement(
          Dropdown.Content,
          null,
          createElement(RowActiveMenuItem, { id: "c1", active, noun: { one: "customer", many: "customers" }, setActive: async () => ({ successCount: 0, failedCount: 0, errors: [] }) }),
        ),
      ),
      { pathname: "/b/x/customers", ...access },
    );
  assert.match(openMenu(true), /role="menuitem"[^>]*>[\s\S]*Deactivate/);
  assert.doesNotMatch(openMenu(true), />\s*Activate/);
  assert.match(openMenu(false), /role="menuitem"[^>]*>[\s\S]*Activate/);
  assert.doesNotMatch(openMenu(false), /Deactivate/);
  // Needs edit rights, like the pencil.
  assert.doesNotMatch(openMenu(true, { readOnly: true }), /role="menuitem"/);

  // And the table wires each row's own state into it, next to Statement, with no Edit item.
  const source = readFileSync(path.join(process.cwd(), "src/modules/shared/party-table.tsx"), "utf8");
  const menu = source.slice(source.indexOf("menu={"), source.indexOf("/>", source.indexOf("<RowActiveMenuItem")));
  assert.match(menu, /Statement/);
  assert.match(menu, /<RowActiveMenuItem id=\{party\.id\} active=\{party\.isActive\}/);
  assert.doesNotMatch(menu, /FileEdit|Pencil|\bEdit\b/);
});

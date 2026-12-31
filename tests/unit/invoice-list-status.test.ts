import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { PermissionsProvider } from "../../src/components/permissions-provider";
import { TooltipProvider } from "../../src/components/ui/tooltip";
import { PurchaseInvoiceTable } from "../../src/modules/purchase-invoices/purchase-invoice-table";
import { InvoiceTable } from "../../src/modules/sales-invoices/invoice-table";

const summary = { filteredTotal: 4, unfilteredTotal: 4, overdueCount: 0, currencyTotals: [] } as never;
const rows = [["draft", null], ["void", null], ["pending_approval", null], ["posted", "paid"]] as const;
/** The Payment column of every row, with the Document column switched off. */
const payments = (table: ReactElement) => {
  const provider: Parameters<typeof PermissionsProvider>[0] = { capabilities: {} as never, isAdministrator: true, children: createElement(TooltipProvider, null, table) };
  const markup = renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: {} as never }, createElement(NuqsTestingAdapter, null, createElement(PermissionsProvider, provider))));
  const body = markup.slice(markup.indexOf("<tbody"), markup.indexOf("</tbody>"));
  return [...body.matchAll(/<tr[\s\S]*?<\/tr>/g)].map(([row]) => ["Draft", "Cancelled", "Pending approval", "Posted", "Paid"].filter((status) => row.includes(`>${status}<`)));
};
const expected = [["Draft"], ["Cancelled"], ["Pending approval"], ["Paid"]];

test("the Payment column of the invoice lists says Draft or Cancelled where nothing is due", () => {
  const sales = rows.map(([documentStatus, paymentStatus], index) => ({ id: `s${index}`, invoiceNumber: `INV-${index}`, customerId: "c", customerName: "Buyer", invoiceDate: "2026-12-01", dueDate: "2026-12-31", totalMinor: 100, balanceMinor: 0, currencyCode: "AED", currencyMinorUnit: 2, documentStatus, paymentStatus, projectIds: [], projectNames: [] }));
  assert.deepEqual(payments(createElement(InvoiceTable, { businessId: "b", invoices: sales, summary, serverSnapshot: { documentStatus: false } })), expected);
  const bought = rows.map(([document_status, paymentStatus], index) => ({ id: `p${index}`, internal_number: `PI-${index}`, supplier_id: "s", supplier_name: "Seller", supplier_invoice_number: "1", invoice_date: "2026-12-01", due_date: "2026-12-31", total_minor: 100, balanceMinor: 0, currency_code: "AED", currency_minor_unit: 2, document_status, paymentStatus, projectIds: [], projectNames: [] }));
  assert.deepEqual(payments(createElement(PurchaseInvoiceTable, { businessId: "b", invoices: bought, summary, serverSnapshot: { document: false } })), expected);
});

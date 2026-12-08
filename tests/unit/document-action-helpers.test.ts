import assert from "node:assert/strict";
import test from "node:test";

const {
  pricedLinesToInput,
  withLineAccount,
  exchangeRateToInput,
  businessPath,
  businessDocumentPaths,
  APPROVALS_AND_OVERVIEW,
  documentUrl,
  savedDocumentNotice,
} = await import("../../src/modules/documents/engine/document-action-helpers");

const stored = [
  { itemId: "item-1", description: "Widget", quantityMicros: 15_000, discountType: "percentage", discountValue: "5", unitPriceMinor: 12_345, taxCodeId: "tax-5", projectId: "prj-1", customFields: { f1: "SER-1" } },
  { itemId: null, description: "Service", quantityMicros: 10_000, discountType: null, discountValue: null, unitPriceMinor: 5, taxCodeId: null, projectId: null },
];

test("converted lines copy prices at the currency's built-in precision and drop custom fields", () => {
  assert.deepEqual(pricedLinesToInput(stored, "AED"), [
    { itemId: "item-1", description: "Widget", quantity: "1.5", discountType: "percentage", discountValue: "5", unitPrice: "123.45", taxCodeId: "tax-5", projectId: "prj-1" },
    { itemId: "", description: "Service", quantity: "1", discountType: "none", discountValue: "0", unitPrice: "0.05", taxCodeId: "", projectId: "" },
  ]);
});

test("duplicated lines use the configured minor unit and keep custom fields", () => {
  const [first, second] = pricedLinesToInput(stored, "AED", { minorUnit: 3, customFields: true });
  assert.equal(first.unitPrice, "12.345");
  assert.deepEqual(first.customFields, { f1: "SER-1" });
  assert.deepEqual(second.customFields, {});
});

test("invoice lines from an order all start on the given account", () => {
  const lines = withLineAccount(pricedLinesToInput(stored, "AED"), "expenseAccountId", "acct-exp");
  assert.deepEqual(lines.map((line) => line.expenseAccountId), ["acct-exp", "acct-exp"]);
  assert.equal("salesAccountId" in lines[0], false);
});

test("exchange-rate fields fall back to the requested source", () => {
  assert.deepEqual(exchangeRateToInput({ currencyCode: "USD", exchangeRateToBase: "3.6725", exchangeRateDate: null, exchangeRateSource: null }, "Manual"), {
    currencyCode: "USD", exchangeRateToBase: "3.6725", exchangeRateDate: "", exchangeRateSource: "Manual",
  });
  assert.equal(exchangeRateToInput({ currencyCode: "AED", exchangeRateToBase: 1, exchangeRateDate: "2035-01-01", exchangeRateSource: "CBUAE" }, "Base").exchangeRateSource, "CBUAE");
});

test("business paths are rooted at the business", () => {
  assert.equal(businessPath("biz-1", "sales/invoices"), "/b/biz-1/sales/invoices");
});

test("document revalidation covers the list, each non-empty id, then related pages and layouts", () => {
  assert.deepEqual(businessDocumentPaths("biz-1", "sales/credit-notes"), [{ path: "/b/biz-1/sales/credit-notes" }]);
  assert.deepEqual(businessDocumentPaths("biz-1", "sales/credit-notes", [null, "cn-2", undefined, ""]), [
    { path: "/b/biz-1/sales/credit-notes" },
    { path: "/b/biz-1/sales/credit-notes/cn-2" },
  ]);
  assert.deepEqual(
    businessDocumentPaths("biz-1", "sales/receipts", ["rc-1"], ["sales/invoices", ...APPROVALS_AND_OVERVIEW, { layout: "banking/pdcs" }]),
    [
      { path: "/b/biz-1/sales/receipts" },
      { path: "/b/biz-1/sales/receipts/rc-1" },
      { path: "/b/biz-1/sales/invoices" },
      { path: "/b/biz-1/approvals" },
      { path: "/b/biz-1/overview" },
      { path: "/b/biz-1/banking/pdcs", type: "layout" },
    ],
  );
});

test("document URLs keep parameter order, encode values and skip undefined ones", () => {
  assert.equal(documentUrl("/b/biz-1/sales/invoices/inv-1"), "/b/biz-1/sales/invoices/inv-1");
  assert.equal(
    documentUrl("/b/biz-1/sales/invoices/inv-1", { composeEmail: 1, notice: "Invoice posted & advance credit applied" }),
    `/b/biz-1/sales/invoices/inv-1?composeEmail=1&notice=${encodeURIComponent("Invoice posted & advance credit applied")}`,
  );
  assert.equal(documentUrl("/p/new", { notice: "Draft saved", fresh: 42, skip: undefined }), "/p/new?notice=Draft%20saved&fresh=42");
});

test("the saved-document notice follows the approval status", () => {
  const notices = { posted: "Invoice posted", draft: "Draft saved" };
  assert.equal(savedDocumentNotice("pending_approval", notices), "Submitted for approval");
  assert.equal(savedDocumentNotice("posted", notices), "Invoice posted");
  assert.equal(savedDocumentNotice("draft", notices), "Draft saved");
  assert.equal(savedDocumentNotice(undefined, notices), "Draft saved");
});

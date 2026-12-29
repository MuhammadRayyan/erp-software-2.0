import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { migrateBusinessDatabase } from "../../src/core/db/business-migrations";

const {
  pricedLinesToInput,
  withLineAccount,
  exchangeRateToInput,
  businessPath,
  businessDocumentPaths,
  APPROVALS_AND_OVERVIEW,
  documentUrl,
} = await import("../../src/modules/documents/engine/document-action-helpers");
const { getBusinessTodayIso } = await import("../../src/core/format");

const stored = [
  { itemId: "item-1", description: "Widget", quantityMicros: 15_000, discountType: "percentage", discountValue: "5", unitPriceMinor: 12_345, taxCodeId: "tax-5", projectId: "prj-1", customFields: { f1: "SER-1" } },
  { itemId: null, description: "Service", quantityMicros: 10_000, discountType: null, discountValue: null, unitPriceMinor: 5, taxCodeId: null, projectId: null },
];

test("converted lines copy prices at the currency's built-in precision; custom fields go along under the ids of the source", () => {
  assert.deepEqual(pricedLinesToInput(stored, "AED"), [
    { itemId: "item-1", description: "Widget", quantity: "1.5", discountType: "percentage", discountValue: "5", unitPrice: "123.45", taxCodeId: "tax-5", projectId: "prj-1", customFields: { f1: "SER-1" } },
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

test("a document made today keeps today's exchange rate, and leaves an older one blank", () => {
  const today = getBusinessTodayIso();
  const sqlite = new Database(":memory:");
  migrateBusinessDatabase(sqlite, "copy-rate-test");
  assert.deepEqual(exchangeRateToInput(sqlite, { currencyCode: "USD", exchangeRateToBase: "3.6725", exchangeRateDate: today, exchangeRateSource: null }, "Manual"), {
    currencyCode: "USD", exchangeRateToBase: "3.6725", exchangeRateDate: today, exchangeRateSource: "Manual",
  });
  for (const exchangeRateDate of ["2020-01-01", null]) {
    assert.deepEqual(exchangeRateToInput(sqlite, { currencyCode: "USD", exchangeRateToBase: "3.6725", exchangeRateDate, exchangeRateSource: "CBUAE" }, "Manual"), {
      currencyCode: "USD", exchangeRateToBase: "", exchangeRateDate: "", exchangeRateSource: "",
    });
  }
  assert.equal(exchangeRateToInput(sqlite, { currencyCode: "AED", exchangeRateToBase: "1", exchangeRateDate: "2020-01-01", exchangeRateSource: null }, "Base").exchangeRateToBase, "1");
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

test("the message says posted only when this save posted it", async () => {
  const { documentNotice, recordNotice } = await import("../../src/lib/saved-notice");
  assert.equal(documentNotice("Invoice", undefined, "draft"), "Draft saved");
  assert.equal(documentNotice("Invoice", undefined, "posted"), "Invoice posted");
  assert.equal(documentNotice("Invoice", "draft", "posted"), "Invoice posted");
  assert.equal(documentNotice("Invoice", "draft", "draft"), "Changes saved");
  assert.equal(documentNotice("Invoice", "posted", "posted"), "Changes saved");
  assert.equal(documentNotice("Invoice", undefined, "pending_approval"), "Submitted for approval");
  assert.equal(documentNotice("Invoice", "pending_approval", "pending_approval"), "Changes saved");
  assert.equal(documentNotice("Sales quote", "draft", "issued", "issued"), "Sales quote issued");
  assert.equal(documentNotice("Sales order", "closed", "closed", "issued"), "Changes saved");
  assert.deepEqual([recordNotice("Customer", true), recordNotice("Customer", false)], ["Customer created", "Changes saved"]);
});

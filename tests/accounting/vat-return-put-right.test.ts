import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// The VAT return can be put right and explained: a period nobody finalized yet
// is changed and deleted, an adjustment taken back, what was filed stays to be
// seen, and the FTA audit file names every document as the supplier did, once.

Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-vat-right-")), BETTER_AUTH_SECRET: "vat-right-test-secret-0123456789", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb, closeAllBusinessConnections } = await import("../../src/core/db/business");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { addDaysIso } = await import("../../src/core/dates");
const { closingAhead } = await import("../../src/modules/accounting/closing-ahead");
const { runActivityLogCleanup } = await import("../../src/modules/activity-log/activity-log-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { saveBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createAccount } = await import("../../src/modules/accounting/services/account-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { saveManualJournal, voidManualJournal, vatClearingEntry } = await import("../../src/modules/accounting/services/manual-journal-service");
const { getNextVatReturn } = await import("../../src/modules/reports/overview-metrics-service");
const { REPORT_PRINTS } = await import("../../src/modules/reports/report-prints");
const { reportCsv } = await import("../../src/modules/reports/report-export");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { generateFtaAuditFile } = await import("../../src/modules/tax/faf-service");
const { taxSettingsInputSchema } = await import("../../src/modules/tax/tax-settings-input");
const V = await import("../../src/modules/tax/vat-period-service");
const { vatPeriodBadges, vatPeriodName } = await import("../../src/modules/tax/vat-period-words");
const { getVatTransactionDetail, getVatWorkingPaper, vatDetailTotals } = await import("../../src/modules/tax/vat-report-service");

const u = (await seedDemoData()).admin.id;
test.after(closeAllBusinessConnections);

const VAT = "tax-uae-vat-5";
let made = 0;
function books() {
  const b = createBusiness({ name: `VAT right ${++made} LLC`, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
  const { sqlite } = getBusinessDb(b, u);
  sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 1, default_supply_emirate = 'dubai'").run();
  const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
  const customerId = createCustomer(b, u, { name: "Palm Trading", countryCode: "AE" } as never) as unknown as string;
  const supplierId = createSupplier(b, u, { name: "Jebel Electric", countryCode: "OM" } as never) as unknown as string;
  const line = (description: string, unitPrice: string, account: object) => ({ description, quantity: "1", unitPrice, taxCodeId: VAT, projectId: "", ...account });
  const sell = (date: string, prices: string[], id?: string) => {
    const input = { customerId, invoiceDate: date, taxDate: date, dueDate: addDaysIso(date, 30), lines: prices.map((price, index) => line(`Sold ${index + 1}`, price, { salesAccountId: "acct-sales-4000" })) } as never;
    return id ? (invoices.updateInvoice(b, u, id, input, "post"), id) : invoices.createInvoice(b, u, input, "post");
  };
  const buy = (date: string, number: string, prices: string[], id?: string) => {
    const input = { supplierId, supplierInvoiceNumber: number, invoiceDate: date, taxDate: date, dueDate: addDaysIso(date, 30), lines: prices.map((price, index) => line(`Bought ${index + 1}`, price, { expenseAccountId: "acct-purchases-6100" })) } as never;
    const saved = savePurchaseInvoice(b, u, input, "post", id) as unknown;
    return typeof saved === "string" ? saved : (saved as { id: string }).id;
  };
  const period = (periodReference: string, startDate: string, endDate: string) =>
    V.createVatPeriod(b, u, { periodReference, startDate, endDate, filingDueDate: addDaysIso(endDate, 28) });
  const adjust = (id: string, vatAmount: string, reason: string) => {
    V.addVatAdjustment(b, u, id, { reportBucket: "output_vat_adjustment", amount: "0", vatAmount, reason });
    return pluck<string>("SELECT id FROM vat_adjustments ORDER BY rowid DESC LIMIT 1");
  };
  const steps = (id: string) => V.getVatPeriod(b, u, id)!.history.map((row) => row.step).reverse();
  /** The rows of one part of the audit file. */
  const part = (name: "PurData" | "SupData", from: string, to: string) => {
    const rows = generateFtaAuditFile(b, u, { dateFrom: from, dateTo: to }).csvContent.split(/\r?\n/);
    const [head, ...body] = rows.slice(rows.indexOf(`${name}Start`) + 1, rows.indexOf(`${name}End`)).map((row) => row.split(","));
    return { head, rows: body.map((row) => Object.fromEntries(row.map((cell, index) => [head![index], cell]))) };
  };
  return { b, sqlite, pluck, customerId, supplierId, sell, buy, period, adjust, steps, part };
}

test("a period nobody finalized is changed and deleted; the right one then fits", () => {
  const { b, pluck, period, adjust, steps, sell } = books();
  const wrong = period("Dec 2026", "2026-12-01", "2026-12-13");
  assert.throws(() => period("Q4 2026", "2026-10-01", "2026-12-31"), /These dates overlap with Dec 2026 \(01 Dec 2026 to 13 Dec 2026\)\. Change that period or choose other dates\.$/);
  assert.throws(() => period("Dec 2026", "2027-01-01", "2027-01-31"), /There is a VAT period called Dec 2026 already/);
  adjust(wrong, "50.00", "typed wrong");
  V.markVatPeriodPrepared(b, u, wrong);
  V.updateVatPeriod(b, u, wrong, { periodReference: "Q4 2026", startDate: "2026-10-01", endDate: "2026-12-31", filingDueDate: "2027-01-28" });
  const now = V.getVatPeriod(b, u, wrong)!;
  assert.deepEqual([now.period.period_reference, now.period.start_date, now.period.end_date, now.period.filing_due_date, now.period.status], ["Q4 2026", "2026-10-01", "2026-12-31", "2027-01-28", "open"], "prepared for other dates is not prepared");
  assert.equal(pluck("SELECT COUNT(*) FROM vat_adjustments WHERE period_id = ?", wrong), 1, "its adjustments stay");
  assert.deepEqual(steps(wrong), ["created", "adjustment_added", "prepared", "changed"]);
  assert.match(now.history[0]!.note!, /^Dec 2026, 01 Dec 2026 to 13 Dec 2026, due 10 Jan 2027 → Q4 2026, 01 Oct 2026 to 31 Dec 2026, due 28 Jan 2027$/);
  assert.ok(now.history.every((row) => row.by && !row.by.includes(u)), "people, not ids");
  // Saved as it is: no step. Into another period: refused.
  V.updateVatPeriod(b, u, wrong, { periodReference: "Q4 2026", startDate: "2026-10-01", endDate: "2026-12-31", filingDueDate: "2027-01-28" });
  assert.equal(steps(wrong).length, 4);
  period("Q3 2026", "2026-07-01", "2026-09-30");
  assert.throws(() => V.updateVatPeriod(b, u, wrong, { periodReference: "Q4 2026", startDate: "2026-09-30", endDate: "2026-12-31", filingDueDate: "2027-01-28" }), /overlap with Q3 2026/);

  const invoice = sell("2026-11-02", ["100.00"]);
  V.deleteVatPeriod(b, u, wrong);
  assert.equal(V.getVatPeriod(b, u, wrong), null);
  assert.equal(pluck("SELECT COUNT(*) FROM vat_adjustments WHERE period_id = ?", wrong), 0);
  assert.equal(pluck("SELECT document_status FROM sales_invoices WHERE id = ?", invoice), "posted");
  const entry = JSON.parse(pluck("SELECT details_json FROM activity_logs WHERE entity_id = ? AND action = 'deleted'", wrong));
  assert.deepEqual(entry.adjustments, ["typed wrong: output VAT AED 50.00"]);
  period("01 Oct 2026 – 04 Oct 2026", "2026-10-01", "2026-10-04");
  assert.throws(() => period("Q4 2026", "2026-10-01", "2026-12-31"), /overlap with another period, 01 Oct 2026 to 04 Oct 2026\. Change/);
  period("Rest", "2026-10-05", "2026-12-31");
});

test("a reopened return can be put right although a later one is finalized; the finalized ones stay as they are", () => {
  const { b, pluck, period, sell } = books();
  const [q1, q2, q3] = [period("Q1 2026", "2026-01-01", "2026-03-31"), period("Q2 2026", "2026-04-01", "2026-06-30"), period("Q3 2026", "2026-07-01", "2026-09-30")];
  const old = sell("2026-02-03", ["100.00"]);
  for (const id of [q1, q2, q3]) V.finalizeVatPeriod(b, u, id);
  assert.throws(() => sell("2026-02-04", ["1.00"]), /VAT period is finalized, up to 30 Sep 2026\. Choose a later date, or reopen the period in UAE VAT return\./);
  V.reopenVatPeriod(b, u, q1, { reason: "Sale forgotten" });
  assert.equal(pluck("SELECT tax_lock_date FROM business_tax_settings"), "2026-09-30");
  sell("2026-02-04", ["50.00"]);
  sell("2026-02-03", ["110.00"], old);
  assert.equal(getVatWorkingPaper(b, u, q1).netVatMinor, 800);
  for (const date of ["2025-12-31", "2026-04-01", "2026-09-30"]) assert.throws(() => sell(date, ["1.00"]), /VAT period is finalized/, date);
  V.finalizeVatPeriod(b, u, q1);
  assert.throws(() => sell("2026-02-05", ["1.00"]), /VAT period is finalized/);
});

test("a period finalized once is never changed or deleted, and its history keeps everything", async () => {
  const { b, pluck, sqlite, period, adjust, sell } = books();
  const id = period("Q3 2026", "2026-07-01", "2026-09-30");
  sell("2026-08-05", ["1000.00"]);
  const other = { periodReference: "Other", startDate: "2026-07-01", endDate: "2026-09-29", filingDueDate: "2026-10-28" };
  const held = (state: string) => {
    const before = JSON.stringify([sqlite.prepare("SELECT * FROM vat_periods").all(), sqlite.prepare("SELECT * FROM vat_period_audit").all(), sqlite.prepare("SELECT * FROM vat_period_snapshots").all()]);
    assert.throws(() => V.updateVatPeriod(b, u, id, other), /was finalized before/, state);
    assert.throws(() => V.deleteVatPeriod(b, u, id), /was finalized before/, state);
    assert.equal(V.getVatPeriod(b, u, id)!.canChange, false);
    assert.equal(JSON.stringify([sqlite.prepare("SELECT * FROM vat_periods").all(), sqlite.prepare("SELECT * FROM vat_period_audit").all(), sqlite.prepare("SELECT * FROM vat_period_snapshots").all()]), before, state);
  };
  V.finalizeVatPeriod(b, u, id);
  held("finalized");
  const adjustment = pluck<string | undefined>("SELECT id FROM vat_adjustments");
  assert.equal(adjustment, undefined);
  V.markVatPeriodFiledExternally(b, u, id, { filedAt: "2026-10-27", filingReference: "VAT-Q3" });
  held("filed");
  V.reopenVatPeriod(b, u, id, { reason: "A late bill" });
  held("reopened");
  const wrong = adjust(id, "7.50", "typed wrong");
  V.markVatPeriodPrepared(b, u, id);
  held("prepared again");
  V.finalizeVatPeriod(b, u, id);
  assert.throws(() => V.removeVatAdjustment(b, u, id, wrong), /Reopen the VAT period before/);
  V.reopenVatPeriod(b, u, id, { reason: "Once more" });
  const audit = pluck<number>("SELECT COUNT(*) FROM vat_period_audit WHERE period_id = ?", id);
  // The history goes by the time of each step; nobody does two in the same millisecond, a test does.
  await new Promise((resolve) => setTimeout(resolve, 5));
  V.removeVatAdjustment(b, u, id, wrong);
  assert.throws(() => V.removeVatAdjustment(b, u, id, wrong), /not there any more/, "two tabs");
  assert.equal(pluck("SELECT COUNT(*) FROM vat_period_audit WHERE period_id = ?", id), audit, "nothing is taken out of the history");
  const [last] = V.getVatPeriod(b, u, id)!.history;
  assert.deepEqual([last!.step, last!.note], ["adjustment_removed", "typed wrong: output VAT AED 7.50"]);
  assert.equal(getVatWorkingPaper(b, u, id).netVatMinor, 5_000);
  // Clearing the activity log leaves the history of VAT periods alone.
  sqlite.prepare("UPDATE activity_logs SET created_at = '2020-01-01T00:00:00.000Z'").run();
  runActivityLogCleanup(b, u, 30);
  assert.ok(V.getVatPeriod(b, u, id)!.history.some((row) => row.step === "adjustment_removed"));
});

test("without its line in the history an adjustment stays; only administrators change periods", async () => {
  const { b, sqlite, pluck, period, adjust } = books();
  const id = period("Q1 2026", "2026-01-01", "2026-03-31");
  const wrong = adjust(id, "1.00", "typed wrong");
  sqlite.exec("CREATE TEMP TRIGGER log_down BEFORE INSERT ON main.activity_logs BEGIN SELECT RAISE(ABORT, 'log unavailable'); END;");
  try {
    assert.throws(() => V.removeVatAdjustment(b, u, id, wrong), /nothing was changed/);
  } finally {
    sqlite.exec("DROP TRIGGER temp.log_down");
  }
  assert.equal(pluck("SELECT COUNT(*) FROM vat_adjustments"), 1);
  const staff = await createAndAddBusinessUser(b, u, { name: "Staff", email: "vat-staff@example.com", password: "vat-staff-pass-1", role: "standard" } as never);
  const staffId = typeof staff === "string" ? staff : (staff as { id?: string; userId?: string }).id ?? (staff as { userId: string }).userId;
  for (const attempt of [() => V.updateVatPeriod(b, staffId, id, { periodReference: "X1", startDate: "2026-01-01", endDate: "2026-03-31", filingDueDate: "2026-04-28" }), () => V.deleteVatPeriod(b, staffId, id), () => V.removeVatAdjustment(b, staffId, id, wrong)]) assert.throws(attempt);
});

test("a period cleared by a journal entry is deleted once the entry is void", () => {
  const { b, pluck, period, sell } = books();
  const id = period("Q1 2026", "2026-01-01", "2026-03-31");
  sell("2026-02-03", ["100.00"]);
  const entry = vatClearingEntry(b, u, id)!;
  const made = createAccount(b, u, { name: "VAT to pay", groupId: pluck("SELECT group_id FROM accounts WHERE id = 'acct-vat-payable-2100'") } as never) as unknown;
  const owed = typeof made === "string" ? made : (made as { id: string }).id;
  const journal = saveManualJournal(b, u, { ...entry, lines: entry.lines.map((line) => ({ ...line, accountId: line.accountId || owed })) }, "post") as unknown as string;
  const journalId = typeof journal === "string" ? journal : pluck<string>("SELECT id FROM manual_journals");
  assert.throws(() => V.deleteVatPeriod(b, u, id), /clears the VAT of this period\. Delete that first\./);
  voidManualJournal(b, u, journalId);
  V.deleteVatPeriod(b, u, id);
  assert.equal(pluck("SELECT COUNT(*) FROM manual_journals WHERE vat_period_id IS NOT NULL"), 0);
});

test("after reopening, what was filed is there with its figures, and how much differs", () => {
  const { b, period, sell } = books();
  const id = period("Q3 2026", "2026-07-01", "2026-09-30");
  sell("2026-08-05", ["84370.00"]);
  const compare = () => V.compareWithFiled(b, u, id, getVatWorkingPaper(b, u, id));
  assert.equal(compare(), null, "never filed");
  V.finalizeVatPeriod(b, u, id);
  V.markVatPeriodFiledExternally(b, u, id, { filedAt: "2026-10-27", filingReference: "VAT-Q3-551" });
  assert.equal(compare(), null, "filed: what is shown is what was filed");
  assert.equal(getNextVatReturn(b, u, "2026-12-29"), null);
  V.reopenVatPeriod(b, u, id, { reason: "Sale forgotten" });
  assert.deepEqual([compare()!.differenceMinor, compare()!.boxes], [0, []]);
  assert.equal(getNextVatReturn(b, u, "2026-12-29"), null, "it was filed, so it is not overdue");
  sell("2026-09-01", ["200.00"]);
  const found = compare()!;
  assert.deepEqual([found.filedAt, found.reference, found.filedNetMinor, found.differenceMinor], ["2026-10-27", "VAT-Q3-551", 421_850, 1_000]);
  assert.deepEqual(found.boxes.map(({ box, was, is }) => [box, was.amountMinor, is.amountMinor, was.vatMinor, is.vatMinor]), [["1b", 8_437_000, 8_457_000, 421_850, 422_850], ["8", 8_437_000, 8_457_000, 421_850, 422_850]]);
  const [filing] = V.getVatPeriod(b, u, id)!.history.filter((row) => row.filing);
  assert.deepEqual([filing!.filing!.filedAt, filing!.filing!.reference, filing!.filing!.netVatMinor], ["2026-10-27", "VAT-Q3-551", 421_850]);
  // The PDF of what was filed, and of now.
  const print = (query: Record<string, string>) => reportCsv(REPORT_PRINTS["vat-return"].build({ businessId: b, userId: u, currency: "AED", query: { periodId: id, ...query }, day: (iso) => iso }));
  assert.match(print({ snapshotId: found.snapshotId }), /Filed,2026-10-27 · VAT-Q3-551[\s\S]*14,Payable tax for the period,,4218\.50/);
  assert.match(print({}), /Status,Reopened after filing[\s\S]*14,Payable tax for the period,,4228\.50/);
  assert.throws(() => print({ snapshotId: "missing" }), /was not found/);
  // Prepared again it is still one that was filed, in the CSV, in the comparison and for the Overview.
  V.markVatPeriodPrepared(b, u, id);
  assert.match(print({}), /Status,"?Reopened after filing, Prepared"?\r?\n/);
  assert.equal(compare()!.differenceMinor, 1_000);
  assert.equal(getNextVatReturn(b, u, "2026-12-29"), null);
  // Filed again: two filings, each with its own figures.
  V.finalizeVatPeriod(b, u, id);
  assert.equal(compare()!.differenceMinor, 1_000, "finalized, not filed yet");
  V.markVatPeriodFiledExternally(b, u, id, { filedAt: "2026-12-29" });
  assert.deepEqual(V.getVatPeriod(b, u, id)!.history.filter((row) => row.filing).map(({ filing: one }) => [one!.filedAt, one!.reference, one!.netVatMinor]), [["2026-12-29", null, 422_850], ["2026-10-27", "VAT-Q3-551", 421_850]]);
});

test("the audit file: the supplier's number, the country, lines per document, no replaced versions, and the sums of the return", () => {
  const { b, sqlite, buy, sell, part, period, pluck } = books();
  const bill = buy("2026-05-04", "JE-INV-200", ["900.00", "100.00"]);
  buy("2026-05-04", "JE-INV-200", ["910.00", "100.00"], bill);
  buy("2026-05-04", "JE-INV-200", ["920.00", "80.00", "7.00"], bill);
  const old = buy("2026-05-05", "X", ["10.00"]);
  sqlite.prepare("UPDATE purchase_invoices SET supplier_invoice_number = '' WHERE id = ?").run(old);
  const invoice = sell("2026-05-06", ["500.00", "0.00"]);
  sell("2026-05-06", ["600.00", "1.00"], invoice);
  const gone = sell("2026-05-07", ["40.00"]);
  invoices.voidInvoice(b, u, gone);
  const bank = saveBankAccount(b, u, { name: "Main Bank", currencyCode: "AED", isActive: true } as never) as unknown as string;
  saveBankTransaction(b, u, { bankAccountId: bank, date: "2026-05-08", type: "money_out", contactName: "Fuel station", reference: "F-77", description: "Fuel", lines: [{ accountId: "acct-operating-expenses-6000", taxCodeId: VAT, projectId: "", description: "Diesel for the van", amount: "105.00" }] } as never, "post");

  const from = "2026-05-01", to = "2026-05-31";
  const purchases = part("PurData", from, to);
  assert.deepEqual(purchases.head, ["SupplierName", "SupplierCountry", "SupplierTRN", "InvoiceDate", "InvoiceNo", "PermitNo", "TransactionID", "LineNo", "ProductDescription", "PurchaseValueAED", "VATValueAED", "TaxCode", "FCYCode", "PurchaseFCY", "VATFCY"]);
  const ours = pluck<string>("SELECT internal_number FROM purchase_invoices WHERE id = ?", bill);
  assert.deepEqual(purchases.rows.filter((row) => row.TransactionID === ours).map((row) => [row.SupplierCountry, row.InvoiceNo, row.LineNo, row.ProductDescription, row.PurchaseValueAED]),
    [["OM", "JE-INV-200", "1", "Bought 1", "920.00"], ["OM", "JE-INV-200", "2", "Bought 2", "80.00"], ["OM", "JE-INV-200", "3", "Bought 3", "7.00"]], "once, as it is now");
  const unnumbered = purchases.rows.find((row) => row.PurchaseValueAED === "10.00")!;
  assert.deepEqual([unnumbered.InvoiceNo, unnumbered.LineNo], [unnumbered.TransactionID, "1"], "ours where the supplier's was not typed");
  const fuel = purchases.rows.find((row) => row.SupplierName === "Fuel station")!;
  assert.deepEqual([fuel.InvoiceNo, fuel.ProductDescription, fuel.SupplierCountry, fuel.TransactionID!.startsWith("BT-")], ["F-77", "Diesel for the van", "", true]);

  const supplies = part("SupData", from, to);
  assert.deepEqual(supplies.head!.slice(0, 8), ["CustomerName", "CustomerCountry", "CustomerTRN", "InvoiceDate", "InvoiceNo", "TransactionID", "LineNo", "ProductDescription"]);
  assert.deepEqual(supplies.rows.filter((row) => row.InvoiceDate === "2026-05-06").map((row) => [row.CustomerCountry, row.LineNo, row.ProductDescription, row.SupplyValueAED]), [["AE", "1", "Sold 1", "600.00"], ["AE", "2", "Sold 2", "1.00"]]);

  // The file, the list behind the boxes, the boxes and the VAT rows all come to the same.
  const id = period("May 2026", from, to);
  const { totals } = generateFtaAuditFile(b, u, { periodId: id });
  const report = getVatWorkingPaper(b, u, id);
  const [sold, bought] = vatDetailTotals(getVatTransactionDetail(b, u, { periodId: id }));
  assert.deepEqual([sold!.label, sold!.netMinor, sold!.outputMinor], ["Total sales", totals.suppliesNetAedMinor, report.vat201.box12TotalDueMinor]);
  assert.deepEqual([bought!.label, bought!.netMinor, bought!.recoverableMinor], ["Total purchases", totals.purchasesNetAedMinor, report.vat201.box13RecoverableMinor]);
  assert.deepEqual(sqlite.prepare("SELECT SUM(output_vat_minor) AS o, SUM(recoverable_vat_minor) AS r FROM tax_entries WHERE tax_date BETWEEN ? AND ?").get(from, to), { o: totals.suppliesVatAedMinor, r: totals.purchasesVatAedMinor });

  // A version that was taken back on another day (old data) stays, so the file still adds up for either month.
  for (const [suffix, day, sign] of [["superseded", "2026-05-04", 1], ["amendment", "2026-06-01", -1]] as const) {
    const row = sqlite.prepare("SELECT * FROM tax_entries WHERE source_id = ? LIMIT 1").get(bill) as Record<string, unknown>;
    const signed = Object.fromEntries(Object.entries(row).map(([name, value]) => [name, /_minor$/.test(name) ? sign * Number(value) : value]));
    Object.assign(signed, { id: `old-${suffix}`, source_type: `purchase_invoice_${suffix}`, source_id: `${bill}:1`, tax_date: day });
    sqlite.prepare(`INSERT INTO tax_entries (${Object.keys(signed).join(", ")}) VALUES (${Object.keys(signed).map((name) => `@${name}`).join(", ")})`).run(signed);
  }
  for (const [start, end] of [[from, to], ["2026-06-01", "2026-06-30"]] as const) {
    const net = sqlite.prepare("SELECT SUM(base_net_minor) FROM tax_entries WHERE direction = 'purchases' AND tax_date BETWEEN ? AND ?").pluck().get(start, end);
    assert.equal(generateFtaAuditFile(b, u, { dateFrom: start, dateTo: end }).totals.purchasesNetAedMinor, net);
  }
});

test("the list behind a box: the supplier's number and totals over everything, in the PDF too", () => {
  const { b, buy, sell } = books();
  const bill = buy("2026-05-04", "JE-INV-9", ["100.00"]);
  buy("2026-05-04", "JE-INV-9", ["120.00"], bill);
  const rows = getVatTransactionDetail(b, u, {});
  assert.ok(rows.length === 1 && rows.every((row) => row.supplier_number === "JE-INV-9"), "once, however often it is edited");
  assert.deepEqual(vatDetailTotals(rows).map(({ label, netMinor, vatMinor, recoverableMinor }) => [label, netMinor, vatMinor, recoverableMinor]), [["Total", 12_000, 600, 600]]);
  assert.deepEqual(vatDetailTotals([]), []);
  sell("2026-05-04", ["10.00"]);
  const print = reportCsv(REPORT_PRINTS["vat-transactions"].build({ businessId: b, userId: u, currency: "AED", query: {}, day: (iso) => iso }));
  assert.match(print, /JE-INV-9 · PI/);
  assert.match(print, /Total sales,,,,,,10\.00,0\.50,\r?\nTotal purchases,,,,,,120\.00,6\.00,6\.00/);
});

test("words: the period's name from its dates, its status, and what closing ahead stops", () => {
  assert.deepEqual([
    ["2026-10-01", "2026-12-31"], ["2026-12-01", "2026-12-31"], ["2026-02-01", "2026-04-30"], ["2026-11-01", "2027-01-31"], ["2026-01-01", "2026-12-31"], ["2028-02-01", "2028-02-29"], ["2026-12-01", "2026-12-13"], ["2026-12-31", "2026-12-01"], ["", "2026-12-31"],
  ].map(([from, to]) => vatPeriodName(from!, to!)), ["Q4 2026", "Dec 2026", "Feb – Apr 2026", "Nov 2026 – Jan 2027", "2026", "Feb 2028", "01 Dec 2026 – 13 Dec 2026", "", ""]);
  const badges = (status: string, filed_at: string | null = null, filing_due_date = "2026-10-28") => vatPeriodBadges({ status, filed_at, filing_due_date }, "2026-12-29").map((badge) => badge.label);
  assert.deepEqual([badges("open"), badges("open", null, "2026-12-28"), badges("open", null, "2026-12-29"), badges("prepared"), badges("reopened"), badges("reopened", "2026-10-27"), badges("prepared", "2026-10-27"), badges("finalized"), badges("finalized", "2026-10-27"), badges("filed_externally", "2026-10-27")],
    [["Overdue by 62 days"], ["Overdue by 1 day"], ["To file"], ["Overdue by 62 days", "Prepared"], ["Overdue by 62 days", "Reopened"], ["Reopened after filing"], ["Reopened after filing", "Prepared"], ["Finalized"], ["Finalized"], ["Filed"]]);
  assert.equal(closingAhead("2026-12-28", "2026-12-29"), null);
  assert.match(closingAhead("2027-12-31", "2026-12-29")!, /Until then nothing dated up to 31 Dec 2027 can be entered\.$/);
  assert.match(closingAhead("2026-12-29", "2026-12-29")!, /^Today is not over yet\./);
});

test("VAT registration: each wrong field has its own message, and the date is not needed", () => {
  const messages = (input: object) => { const { success, error } = taxSettingsInputSchema.safeParse(input); return success ? null : error.issues.map((issue) => [issue.path[0], issue.message]); };
  assert.equal(messages({ vatRegistered: true, trn: "1000 0000 0000 003", defaultSupplyEmirate: "dubai" }), null);
  assert.deepEqual(messages({ vatRegistered: true, trn: "10000000000003" }), [["trn", "A UAE TRN is 15 digits starting with 1."], ["defaultSupplyEmirate", "Choose the emirate."]]);
  assert.deepEqual(messages({ vatRegistered: true, defaultSupplyEmirate: "dubai", vatRegistrationEffectiveDate: "2026-02-01", vatDeregistrationDate: "2026-01-01" })?.map(([field]) => field), ["trn", "vatDeregistrationDate"]);
});

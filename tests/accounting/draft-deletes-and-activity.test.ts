import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

// Drafts of bank transactions and payslips can be deleted; a copied bill waits
// for its own supplier number; receipts, payments and delivery notes can be
// emailed; and money, stock and settings changes are in the activity log, once
// each, and not at all when they fail.

delete process.env.SMTP_HOST;

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getSystemDb, getSystemSqlite } = await import("../../src/core/db/system");
const { memberships, users } = await import("../../src/core/db/system-schema");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const banking = await import("../../src/modules/banking/bank-transaction-service");
const { createBankTransfer, voidBankTransfer } = await import("../../src/modules/banking/bank-transfer-service");
const accounts = await import("../../src/modules/banking/bank-account-service");
const statements = await import("../../src/modules/banking/statement-service");
const matching = await import("../../src/modules/banking/matching-service");
const reconciliation = await import("../../src/modules/banking/reconciliation-service");
const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const payroll = await import("../../src/modules/payroll/services/payslip-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const deliveries = await import("../../src/modules/inventory/delivery-note-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { getSettlementEmailDefaults } = await import("../../src/modules/settlement/settlement-email");
const { sendDocumentEmail } = await import("../../src/modules/email/document-email-send");
const { saveOpeningBalances } = await import("../../src/modules/accounting/services/opening-balances-service");
const { getAccountingSettings, updateInvoiceNumbering } = await import("../../src/modules/accounting/services/accounting-settings-service");
const { recodeSelectedLines } = await import("../../src/modules/accounting/services/find-and-recode-service");
const currency = await import("../../src/modules/currency/exchange-rate");
const terms = await import("../../src/modules/payment-terms/payment-terms-service");
const units = await import("../../src/modules/units-of-measure/uom-service");
const { saveEmailSettings } = await import("../../src/modules/email/email-settings-service");
const { resetEmailTemplate, saveEmailTemplate } = await import("../../src/modules/email/email-template-service");
const vat = await import("../../src/modules/tax/vat-period-service");
const { activityEntityHref, activityEntityLabel, activityFilterOptions } = await import("../../src/modules/activity-log/activity-entities");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const today = new Date().toISOString().slice(0, 10);
const expense = pluck<string>("SELECT id FROM accounts WHERE type = 'expense' LIMIT 1");
const income = pluck<string>("SELECT id FROM accounts WHERE type = 'income' LIMIT 1");
const customerId = createCustomer(businessId, userId, { name: "Log Customer", email: "ar@customer.example", isActive: true });
const supplierId = idOf(createSupplier(businessId, userId, { name: "Log Supplier", email: "ar@supplier.example" } as never));
const account = (name: string) => accounts.saveBankAccount(businessId, userId, { name, accountCode: "", bankName: "ENBD", accountNumberMasked: "", currencyCode: "AED", ledgerAccountId: "", isCashAccount: false, isActive: true } as never);
const bank = account("Log Bank");
const otherBank = account("Second Bank");

type Entry = { action: string; entity_type: string; entity_id: string; entity_number: string | null; summary: string; details_json: string | null };
/** The log entries `run` adds, oldest first. */
function logged(run: () => unknown): Entry[] {
  const last = pluck<number>("SELECT COALESCE(MAX(rowid), 0) FROM activity_logs");
  run();
  return sqlite.prepare("SELECT action, entity_type, entity_id, entity_number, summary, details_json FROM activity_logs WHERE rowid > ? ORDER BY rowid").all(last) as Entry[];
}
const words = (entries: Entry[]) => entries.map((entry) => [entry.action, entry.entity_type, entry.summary]);
const fails = (run: () => unknown, message: RegExp) => assert.deepEqual(logged(() => assert.throws(run, message)), [], "a refused change is not logged");

function member(modules: Record<string, string[]>) {
  const id = randomUUID();
  getSystemDb().insert(users).values({ id, name: "Clerk", email: `${id}@example.test`, emailVerified: true, createdAt: new Date(), updatedAt: new Date(), isSuperAdmin: false, status: "active", maxBusinesses: 0, maxUsers: 0, isTenantAdmin: false }).run();
  getSystemDb().insert(memberships).values({ id: randomUUID(), businessId, userId: id, role: "standard", modulesJson: JSON.stringify(modules), createdAt: new Date().toISOString() }).run();
  return id;
}
const clerk = member({ banking: ["view", "create", "edit", "post"], payroll: ["view", "create", "edit", "post"], sales: ["view"] });

const spend = (amount = "105.00", extra: object = {}) => ({ bankAccountId: bank, date: today, taxDate: today, type: "money_out", description: "Fuel", lines: [{ accountId: expense, taxCodeId: "tax-out-of-scope", description: "Fuel", amount }], ...extra }) as never;
const number = (id: string) => pluck<string>("SELECT transaction_number FROM bank_transactions WHERE id = ?", id);

test("a draft bank transaction can be deleted, by someone with the right, and only as a draft", () => {
  const draft = banking.saveBankTransaction(businessId, userId, spend(), "draft");
  const name = number(draft);
  fails(() => banking.deleteDraftBankTransaction(businessId, clerk, draft), /PERMISSION_DENIED/);
  assert.deepEqual(words(logged(() => banking.deleteDraftBankTransaction(businessId, userId, draft))), [["deleted", "bank_transaction", `Deleted draft bank transaction ${name}`]]);
  assert.equal(pluck("SELECT COUNT(*) FROM bank_transactions WHERE id = ?", draft), 0);
  assert.equal(pluck("SELECT COUNT(*) FROM bank_transaction_lines WHERE bank_transaction_id = ?", draft), 0);
  fails(() => banking.deleteDraftBankTransaction(businessId, userId, draft), /not found/);

  const posted = banking.saveBankTransaction(businessId, userId, spend(), "post");
  fails(() => banking.deleteDraftBankTransaction(businessId, userId, posted), /Only a draft/);
  banking.voidBankTransaction(businessId, userId, posted);
  fails(() => banking.deleteDraftBankTransaction(businessId, userId, posted), /Only a draft/);
});

test("deleting a draft made from a statement line frees the line", () => {
  statements.importBankStatement(businessId, userId, bank, "march.csv", `Date,Description,Amount\n${today},Card fee,-12.00\n`, { date: "Date", description: "Description", amount: "Amount", dateFormat: "YYYY-MM-DD" } as never);
  const line = pluck<string>("SELECT id FROM bank_statement_lines WHERE description = 'Card fee'");
  const draft = banking.saveBankTransaction(businessId, userId, spend("12.00", { statementLineId: line }), "draft");
  assert.throws(() => banking.saveBankTransaction(businessId, userId, spend("12.00", { statementLineId: line }), "draft"), /already attached/);
  banking.deleteDraftBankTransaction(businessId, userId, draft);
  const again = banking.saveBankTransaction(businessId, userId, spend("12.00", { statementLineId: line }), "post");
  assert.equal(pluck("SELECT match_status FROM bank_statement_lines WHERE id = ?", line), "created");
  banking.voidBankTransaction(businessId, userId, again);

  assert.deepEqual(words(logged(() => matching.ignoreStatementLine(businessId, userId, line))), [["updated", "bank_statement", `Ignored statement line "Card fee" of ${today}`]]);
  assert.equal(logged(() => matching.resetStatementLine(businessId, userId, line)).length, 1);
  assert.equal(logged(() => matching.resetStatementLine(businessId, userId, line)).length, 0, "nothing to reset, nothing logged");
  const match = banking.saveBankTransaction(businessId, userId, spend("12.00"), "post");
  const [entry] = logged(() => matching.confirmStatementMatch(businessId, userId, line, "bank_transaction", match));
  assert.equal(entry.summary, `Matched statement line "Card fee" of ${today} to ${number(match)}`);
  assert.equal(activityEntityHref(businessId, { entityType: entry.entity_type, entityId: entry.entity_id, action: entry.action }), `/b/${businessId}/banking/accounts/${bank}`);
});

test("a draft payslip can be deleted; a posted one is voided", () => {
  const employeeId = saveEmployee(businessId, userId, { name: "Sara Ahmed", code: "EMP-77", payItems: [{ itemId: "item-basic-salary", amountMinor: 765_432 }] });
  const input = { employeeId, period: "2026-12", date: today, lines: [{ type: "earnings" as const, description: "Basic", accountId: expense, amountMinor: 765_432 }] };
  const draft = payroll.savePayslip(businessId, userId, input);
  const slip = pluck<string>("SELECT payslip_number FROM payslips WHERE id = ?", draft);
  fails(() => payroll.deleteDraftPayslip(businessId, clerk, draft), /PERMISSION_DENIED/);
  assert.deepEqual(words(logged(() => payroll.deleteDraftPayslip(businessId, userId, draft))), [["deleted", "payslip", `Deleted draft payslip ${slip} for Sara Ahmed, December 2026`]]);
  for (const table of ["payslips WHERE id", "payslip_lines WHERE payslip_id", "document_template_choices WHERE document_id"]) assert.equal(pluck(`SELECT COUNT(*) FROM ${table} = ?`, draft), 0);

  let posted = "";
  const entries = logged(() => {
    posted = payroll.savePayslip(businessId, userId, input);
    payroll.postPayslipToLedger(businessId, userId, posted);
    payroll.postPayslipToLedger(businessId, userId, posted);
  });
  assert.deepEqual(entries.map((entry) => entry.action), ["created", "posted"], "posting an already posted one again logs nothing");
  fails(() => payroll.deleteDraftPayslip(businessId, userId, posted), /Only a draft/);
  assert.deepEqual(logged(() => payroll.voidPayslip(businessId, userId, posted)).map((entry) => entry.action), ["voided"]);
  fails(() => payroll.deleteDraftPayslip(businessId, userId, posted), /Only a draft/);
  assert.ok(!JSON.stringify(sqlite.prepare("SELECT * FROM activity_logs WHERE entity_type IN ('payslip', 'employee')").all()).includes("765432"), "no pay in the log");
});

test("a copied bill has no supplier number, and can't be posted without one", () => {
  const input = { supplierId, supplierInvoiceNumber: "SUP-1", invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ description: "Rent", quantity: "1", unitPrice: "50", discountType: "none", discountValue: "0", expenseAccountId: expense, taxCodeId: "tax-out-of-scope" }] } as never;
  const original = idOf(bills.savePurchaseInvoice(businessId, userId, input, "post"));
  const copies = [1, 2].map(() => idOf(bills.duplicatePurchaseInvoice(businessId, userId, original)));
  for (const copy of copies) assert.equal(bills.getPurchaseInvoice(businessId, userId, copy)!.invoice.supplierInvoiceNumber, "", "two copies can wait at once");
  assert.throws(() => bills.postPurchaseInvoiceDoc(businessId, userId, copies[0]), /Enter the supplier invoice number first/);
  assert.throws(() => bills.postPurchaseInvoiceDoc(businessId, userId, copies[0], "submit_approval"), /Enter the supplier invoice number first/);
  assert.throws(() => bills.savePurchaseInvoice(businessId, userId, { ...(input as object), supplierInvoiceNumber: " " } as never, "draft"), /supplier invoice number/, "a bill typed by hand still needs it");
  assert.throws(() => bills.savePurchaseInvoice(businessId, userId, input, "post", copies[0]), /is already on PI-/);
  bills.savePurchaseInvoice(businessId, userId, { ...(input as object), supplierInvoiceNumber: "SUP-2" } as never, "post", copies[0]);
  assert.equal(pluck("SELECT document_status FROM purchase_invoices WHERE id = ?", copies[0]), "posted");
});

test("receipts and payments: the email goes to the other party, with today's balance and their own PDF", async () => {
  const sale = (amount: string) => invoices.createInvoice(businessId, userId, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ description: "Work", quantity: "1", unitPrice: amount, discountType: "none", discountValue: "0", salesAccountId: income, taxCodeId: "tax-out-of-scope" }] } as never, "post");
  sale("300");
  const receiptId = idOf(createReceipt(businessId, userId, { customerId, date: today, bankAccountId: "acct-bank-1010", amount: "100.00" } as never));
  const document = { number: "RC-9", date: today, status: "posted", amountMinor: 10_000, currencyCode: "AED", partyId: customerId, partyName: "Log Customer", partyEmail: "ar@customer.example" };
  const defaults = getSettlementEmailDefaults(businessId, userId, "Biz", "receipt", document)!;
  assert.equal(defaults.to, "ar@customer.example");
  assert.equal(defaults.subject, "Receipt RC-9 from Biz");
  assert.match(defaults.messageHtml.replace(/&nbsp;|\u00a0/g, " "), /payment of AED 100\.00[\s\S]*account balance is AED 200\.00\./);

  // More paid than owed: a credit, not a balance due.
  createReceipt(businessId, userId, { customerId, date: today, bankAccountId: "acct-bank-1010", amount: "250.00" } as never);
  assert.match(getSettlementEmailDefaults(businessId, userId, "Biz", "receipt", document)!.messageHtml.replace(/&nbsp;|\u00a0/g, " "), /AED 50\.00 in credit/);
  assert.equal(getSettlementEmailDefaults(businessId, userId, "Biz", "receipt", { ...document, partyEmail: null })!.to, "");
  for (const status of ["draft", "pending_approval", "void"]) assert.equal(getSettlementEmailDefaults(businessId, userId, "Biz", "receipt", { ...document, status }), undefined, `not for a ${status} one`);
  assert.equal(getSettlementEmailDefaults(businessId, clerk, "Biz", "receipt", document), undefined, "needs the export right");

  const paymentId = idOf(createSupplierPayment(businessId, userId, { supplierId, date: today, bankAccountId: "acct-bank-1010", amount: "20.00" } as never));
  const payment = getSettlementEmailDefaults(businessId, userId, "Biz", "supplier-payment", { ...document, number: "PY-9", partyId: supplierId, partyName: "Log Supplier", partyEmail: "ar@supplier.example", amountMinor: 2_000 })!;
  assert.equal(payment.subject, "Payment PY-9 from Biz");
  assert.match(payment.messageHtml.replace(/&nbsp;|\u00a0/g, " "), /We have paid you AED 20\.00/);

  const noteId = deliveries.saveDeliveryNote(businessId, userId, { customerId, date: today, lines: [{ description: "Gate valve", quantity: "2" }] } as never, "post");
  const context = { userId, userEmail: "admin@example.com", businessName: "Biz", businessCurrency: "AED" };
  for (const [type, id, documentNumber] of [
    ["sales-receipt", receiptId, pluck<string>("SELECT receipt_number FROM receipts WHERE id = ?", receiptId)],
    ["supplier-payment", paymentId, pluck<string>("SELECT payment_number FROM supplier_payments WHERE id = ?", paymentId)],
    ["delivery-note", noteId, pluck<string>("SELECT delivery_number FROM delivery_notes WHERE id = ?", noteId)],
  ]) {
    const sent = await sendDocumentEmail(context, businessId, type, id, documentNumber, { to: "x@example.com", subject: type, messageHtml: "<p>Attached.</p>", attachPdf: true });
    assert.equal(sent.error, undefined);
    const row = sqlite.prepare("SELECT attachment_filename, related_entity_type, related_entity_id FROM sent_emails WHERE id = ?").get(sent.emailId) as Record<string, string>;
    assert.deepEqual([row.attachment_filename, row.related_entity_type, row.related_entity_id], [`${documentNumber}.pdf`, type.replaceAll("-", "_"), id]);
  }
});

test("money and stock: each change is logged once, with what it was", () => {
  let id = "";
  let draft = "";
  const entries = logged(() => {
    id = banking.saveBankTransaction(businessId, userId, spend(), "draft");
    draft = number(id);
    banking.saveBankTransaction(businessId, userId, spend("90.00"), "draft", id);
    banking.saveBankTransaction(businessId, userId, spend("90.00"), "post", id);
    banking.voidBankTransaction(businessId, userId, id);
  });
  const name = number(id);
  assert.deepEqual(words(entries), [
    ["created", "bank_transaction", `Created draft bank transaction ${draft}: money out AED 105.00`],
    ["updated", "bank_transaction", `Updated draft bank transaction ${draft}: money out AED 90.00`],
    ["posted", "bank_transaction", `Posted bank transaction ${name}: money out AED 90.00`],
    ["voided", "bank_transaction", `Voided bank transaction ${name}`],
  ]);
  fails(() => banking.voidBankTransaction(businessId, userId, id), /Only a posted/);
  fails(() => banking.saveBankTransaction(businessId, userId, spend("10.00", { bankAccountId: randomUUID() }), "post"), /active bank account/);

  const transfer = logged(() => { id = createBankTransfer(businessId, userId, { fromBankAccountId: bank, toBankAccountId: otherBank, date: today, amount: "25.50", toAmount: "", reference: "", description: "" }); voidBankTransfer(businessId, userId, id); });
  assert.deepEqual(transfer.map((entry) => entry.action), ["posted", "voided"]);
  assert.match(transfer[0].summary, /^Posted bank transfer \S+ for AED 25\.50$/);

  const renamed = logged(() => accounts.setBankAccountsActive(businessId, userId, [otherBank, "missing"], false));
  assert.deepEqual(words(renamed), [["updated", "bank_account", 'Deactivated account "Second Bank"']], "a failed one of a batch is not logged");

  const reconciled = logged(() => {
    const started = reconciliation.startReconciliation(businessId, userId, bank, { statementDate: today, statementEndingBalance: "-12.00" });
    reconciliation.completeReconciliation(businessId, userId, bank, started);
  });
  assert.deepEqual(words(reconciled), [["created", "bank_reconciliation", `Started reconciling Log Bank to ${today}`], ["reconciled", "bank_reconciliation", `Reconciled Log Bank to ${today}`]]);

  const note = { customerId, date: today, lines: [{ description: "Gate valve", quantity: "2" }] } as never;
  const stock = logged(() => {
    const draft = deliveries.saveDeliveryNote(businessId, userId, note, "draft");
    deliveries.deleteDeliveryNote(businessId, userId, draft);
    const posted = deliveries.saveDeliveryNote(businessId, userId, note, "post");
    deliveries.saveDeliveryNote(businessId, userId, note, "draft", posted);
    deliveries.voidDeliveryNote(businessId, userId, posted);
  });
  assert.deepEqual(stock.map((entry) => entry.summary.replace(/ \S+$/, "")), ["Created draft delivery note", "Deleted draft delivery note", "Posted delivery note", "Updated posted delivery note", "Voided delivery note"]);
  assert.deepEqual(stock.map((entry) => entry.entity_type), Array(5).fill("delivery_note"));
});

test("books and settings: each change is logged once; secrets are not", () => {
  const one = (run: () => unknown) => { const entries = logged(run); assert.equal(entries.length, 1, JSON.stringify(entries)); return entries[0]; };
  const equity = pluck<string>("SELECT id FROM accounts WHERE type = 'equity' LIMIT 1");
  assert.equal(one(() => saveOpeningBalances(businessId, userId, "2020-01-01", [{ accountId: expense, debitMinor: 100, creditMinor: 0 }, { accountId: equity, debitMinor: 0, creditMinor: 100 }])).summary, "Saved opening balances as of 2020-01-01");
  assert.equal(one(() => saveOpeningBalances(businessId, userId, "2020-01-01", [expense, equity].map((accountId) => ({ accountId, debitMinor: 0, creditMinor: 0 })))).summary, "Cleared opening balances as of 2020-01-01");
  fails(() => saveOpeningBalances(businessId, userId, "2020-01-01", [{ accountId: expense, debitMinor: -1, creditMinor: 0 }]), /non-negative/);

  const settings = getAccountingSettings(businessId, userId);
  const numbering = { ...settings, prefix: settings.invoicePrefix, nextNumber: settings.invoiceNextNumber, padding: settings.invoicePadding } as never;
  assert.deepEqual(JSON.parse(one(() => updateInvoiceNumbering(businessId, userId, numbering)).details_json!), { changed: {} });
  const changed = JSON.parse(one(() => updateInvoiceNumbering(businessId, userId, { ...(numbering as object), projectPrefix: "JOB-" } as never)).details_json!);
  assert.deepEqual(Object.keys(changed.changed), ["project_prefix"]);
  fails(() => updateInvoiceNumbering(businessId, userId, { ...(numbering as object), projectPrefix: settings.invoicePrefix } as never), /already used/);

  const target = pluck<string>("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 AND id <> ? LIMIT 1", expense);
  const spent = banking.saveBankTransaction(businessId, userId, spend(), "post");
  const lineId = pluck<string>("SELECT id FROM bank_transaction_lines WHERE bank_transaction_id = ?", spent);
  const recoded = one(() => recodeSelectedLines(businessId, userId, { lines: [{ lineId, sourceType: "bank_transaction", sourceId: spent }], action: { type: "account", targetAccountId: target } }));
  assert.equal(recoded.summary, `Recoded 1 line on 1 document to account ${pluck("SELECT name FROM accounts WHERE id = ?", target)}`);

  assert.equal(one(() => currency.saveExchangeRate(businessId, userId, { currencyCode: "USD", rateDate: "2036-01-02", rateToBase: "3.6725", source: "Manual" })).entity_type, "currency");
  const rate = pluck<string>("SELECT id FROM exchange_rates WHERE rate_date = '2036-01-02'");
  assert.equal(one(() => currency.deleteExchangeRate(businessId, userId, rate)).summary, "Deleted the USD exchange rate for 2036-01-02");
  assert.equal(logged(() => currency.deleteExchangeRate(businessId, userId, rate)).length, 0);

  let term = "";
  assert.equal(one(() => { term = terms.createPaymentTerm(businessId, userId, { name: "Net 9", days: 9 }).id; }).summary, 'Created payment term "Net 9"');
  assert.equal(one(() => terms.updatePaymentTerm(businessId, userId, term, { name: "Net 10", days: 10 })).action, "updated");
  assert.equal(one(() => terms.deletePaymentTerm(businessId, userId, term)).summary, 'Deleted payment term "Net 10"');
  assert.equal(logged(() => terms.deletePaymentTerm(businessId, userId, term)).length, 0);

  assert.equal(one(() => units.createUnitOfMeasure(businessId, userId, "crate", "Crate", "C62")).summary, 'Created unit "Crate"');
  const unit = pluck<string>("SELECT id FROM units_of_measure WHERE code = 'crate'");
  assert.equal(one(() => units.toggleUnitOfMeasure(businessId, userId, unit, false)).summary, 'Deactivated unit "Crate"');
  assert.equal(one(() => units.deleteUnitOfMeasure(businessId, userId, unit)).summary, 'Deleted unit "Crate"');

  const email = one(() => saveEmailSettings(businessId, userId, { smtpHost: "smtp.example.com", smtpPort: 587, smtpUser: "me", smtpPass: "hunter2-secret", isActive: true } as never));
  assert.ok(!JSON.stringify(email).includes("hunter2"), "never the password");
  assert.equal(one(() => saveEmailTemplate(businessId, userId, "receipt", { subject: "S", body: "B" })).summary, 'Updated the "Receipt" email template: Subject: as delivered → S; Text: as delivered → B');
  assert.match(one(() => resetEmailTemplate(businessId, userId, "receipt")).summary, /^Reset the "Receipt" email template: Subject: S → /);

  let period = "";
  assert.equal(one(() => { period = vat.createVatPeriod(businessId, userId, { periodReference: "2037-Q1", startDate: "2037-01-01", endDate: "2037-03-31", filingDueDate: "2037-04-28" } as never); }).summary, "Created VAT period 2037-Q1");
  const steps = logged(() => {
    vat.markVatPeriodPrepared(businessId, userId, period);
    vat.finalizeVatPeriod(businessId, userId, period);
    vat.reopenVatPeriod(businessId, userId, period, { reason: "A late bill arrived" } as never);
  });
  assert.deepEqual(steps.map((entry) => entry.summary), ["Marked as prepared: VAT period 2037-Q1", "Finalized VAT period 2037-Q1", "Reopened VAT period 2037-Q1"]);
  assert.equal(JSON.parse(steps[2].details_json!).note, "A late bill arrived");
  assert.equal(pluck("SELECT COUNT(*) FROM vat_period_audit WHERE period_id = ?", period), 4, "the period keeps its own history");
});

test("a failed log entry never stops the change, and reaches the error log once", () => {
  const failures = () => getSystemSqlite().prepare("SELECT COUNT(*) FROM system_logs WHERE message LIKE 'ACTIVITY_LOG_WRITE_FAILED%'").pluck().get() as number;
  const before = failures();
  sqlite.exec("CREATE TEMP TRIGGER log_down BEFORE INSERT ON main.activity_logs BEGIN SELECT RAISE(ABORT, 'log unavailable'); END;");
  let id = "";
  try {
    id = banking.saveBankTransaction(businessId, userId, spend(), "post");
  } finally {
    sqlite.exec("DROP TRIGGER temp.log_down");
  }
  assert.equal(pluck("SELECT document_status FROM bank_transactions WHERE id = ?", id), "posted");
  assert.equal(failures(), before + 1);
});

test("the log's entries open their record, unless it was deleted", () => {
  const href = (entityType: string, action = "updated", entityId: string | null = "ID") => activityEntityHref("B", { entityType, entityId, action });
  assert.equal(href("bank_transaction"), "/b/B/banking/transactions/ID");
  assert.equal(href("bank_reconciliation"), "/b/B/banking/accounts/ID?section=reconciliation");
  assert.equal(href("delivery_note"), "/b/B/sales/delivery-notes/ID");
  assert.equal(href("vat_period"), "/b/B/tax/vat/periods/ID");
  assert.equal(href("payslip", "deleted"), null);
  assert.equal(href("payslip", "updated", null), null);
  assert.equal(href("something_new"), null);
  assert.equal(activityEntityLabel("something_new"), "Something new");
  const found = sqlite.prepare("SELECT DISTINCT entity_type FROM activity_logs").pluck().all() as string[];
  const { types } = activityFilterOptions({ types: [...found, "something_new"], actions: [] });
  assert.equal(new Set(types.map((option) => option.label)).size, types.length, "no two filters share a name");
  assert.deepEqual(types.map((option) => option.value).sort(), [...found, "something_new"].sort(), "everything in the log can be filtered");
});

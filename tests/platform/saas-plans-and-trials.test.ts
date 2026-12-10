import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import ts from "typescript";

// SaaS groundwork (system v12): plans, trials, read-only accounts, document
// caps and the TRIAL watermark. Runs on the isolated data directory from
// scripts/test-isolation.mjs.
const { getSystemDb, getSystemSqlite } = await import("../../src/core/db/system");
const { authAccounts, users } = await import("../../src/core/db/system-schema");
const { systemMigrations } = await import("../../src/core/db/migrations/system");
const DB = await import("../../src/core/db/business");
const Plans = await import("../../src/core/admin/plans");
const { addDaysIso } = await import("../../src/core/dates");
const T = await import("../../src/core/admin/tenant-service");
const Audit = await import("../../src/core/admin/audit-service");
const P = await import("../../src/core/permissions/permissions");
const MP = await import("../../src/core/permissions/mutation-permissions");
const AccountState = await import("../../src/core/permissions/account-state");
const Caps = await import("../../src/core/permissions/document-caps");
const B = await import("../../src/core/businesses/business-service");
const Backup = await import("../../src/core/businesses/backup-service");
const M = await import("../../src/core/permissions/membership-service");
const ApiAuth = await import("../../src/core/auth/api-auth");
const Runner = await import("../../src/core/jobs/runner");
const Queue = await import("../../src/core/jobs/job-queue");
const { seedDemoData } = await import("../../src/core/db/seed");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const debitNotes = await import("../../src/modules/debit-notes/debit-note-service");
const salesQuotes = await import("../../src/modules/sales-quotes/quote-service");
const salesOrders = await import("../../src/modules/sales-orders/sales-order-service");
const purchaseQuotes = await import("../../src/modules/purchase-quotes/purchase-quote-service");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");
const deliveryNotes = await import("../../src/modules/inventory/delivery-note-service");
const goodsReceipts = await import("../../src/modules/inventory/goods-receipt-service");
const stockAdjustments = await import("../../src/modules/inventory/stock-adjustment-service");
const bankTransactions = await import("../../src/modules/banking/bank-transaction-service");
const bankTransfers = await import("../../src/modules/banking/bank-transfer-service");
const pdcs = await import("../../src/modules/banking/pdc-service");
const receipts = await import("../../src/modules/receipts/receipt-service");
const supplierPayments = await import("../../src/modules/supplier-payments/supplier-payment-service");
const customers = await import("../../src/modules/customers/customer-service");
const profile = await import("../../src/modules/business-profile/business-profile-service");
const savedReports = await import("../../src/modules/reports/saved-report-service");
const reports = await import("../../src/modules/reports/report-service");
const templates = await import("../../src/modules/document-templates/template-service");
const { sendEmail } = await import("../../src/modules/email/email-service");
const { sendDocumentEmail } = await import("../../src/modules/email/document-email-send");
const { generateDocumentPdf } = await import("../../src/modules/document-templates/pdf-service");
const Extractor = await import("../../src/modules/document-templates/document-data-extractor");
const { templateSettingsSchema } = await import("../../src/modules/document-templates/template-settings");
const { renderLayoutDocument, STARTING_LAYOUT } = await import("../../src/modules/document-templates/layout/layout-html");
const { designToLayout, parseDesign } = await import("../../src/modules/document-templates/layout/design");
const { composeHtmlTemplate } = await import("../../src/modules/document-templates/html-templates/render");
const { documentWatermark } = await import("../../src/modules/document-templates/document-watermark");
const { ModernDocumentTemplate } = await import("../../src/modules/document-templates/react-pdf/modern-document-template");
const { ClassicDocumentTemplate } = await import("../../src/modules/document-templates/react-pdf/classic-document-template");
const { MinimalDocumentTemplate } = await import("../../src/modules/document-templates/react-pdf/minimal-document-template");
const { ClassicStatementDocument } = await import("../../src/modules/document-templates/react-pdf/statement-template");

const sys = getSystemSqlite();

function seedUser(label: string, options: { superAdmin?: boolean } = {}) {
  const id = `${label}-${randomUUID().slice(0, 8)}`;
  const now = new Date();
  getSystemDb().insert(users).values({
    id, name: label, email: `${id}@saas.test`, emailVerified: true, createdAt: now, updatedAt: now,
    isSuperAdmin: Boolean(options.superAdmin), status: "active", maxBusinesses: 3, maxUsers: 10, isTenantAdmin: !options.superAdmin,
  }).run();
  getSystemDb().insert(authAccounts).values({ id: randomUUID(), accountId: id, providerId: "credential", userId: id, password: "hashed", createdAt: now, updatedAt: now }).run();
  return id;
}

const platformAdmin = seedUser("platform", { superAdmin: true });
const seeded = await seedDemoData();
const owner = seeded.admin.id;
const teamMember = seeded.standard.id;
const businessId = seeded.business.id;
const { sqlite } = DB.getBusinessDb(businessId, owner);

const one = <T>(sql: string, ...args: unknown[]) => sqlite.prepare(sql).get(...args) as T;
const vat5 = one<{ id: string }>("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND vat_category = 'standard' AND is_active = 1 LIMIT 1").id;
const pvat5 = one<{ id: string }>("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('purchases','both') AND vat_category = 'standard' AND is_active = 1 LIMIT 1").id;
const income = one<{ id: string }>("SELECT id FROM accounts WHERE type = 'income' AND is_active = 1 LIMIT 1").id;
const expense = one<{ id: string }>("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 LIMIT 1").id;
const bankAccountId = one<{ id: string }>("SELECT id FROM bank_accounts WHERE currency_code = 'AED' OR currency_code IS NULL LIMIT 1").id;
const customerId = customers.createCustomer(businessId, owner, { name: "Trial Customer", isActive: true });
const supplierId = one<{ id: string }>("SELECT id FROM suppliers LIMIT 1").id;
const today = "2026-12-04";
const salesLine = { description: "Work", quantity: "1", unitPrice: "100", salesAccountId: income, taxCodeId: vat5, discountType: "none", discountValue: "" };
const purchaseLine = { description: "Item", quantity: "1", unitPrice: "100", expenseAccountId: expense, taxCodeId: pvat5, discountType: "none", discountValue: "" };
const tradeLine = { description: "Work", quantity: "1", unitPrice: "100", discountType: "none", discountValue: "", taxCodeId: vat5 };

const newInvoice = (userId = owner) =>
  invoices.createInvoice(businessId, userId, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [salesLine] } as never, "draft");
const newQuote = (userId = owner) => salesQuotes.saveSalesQuote(businessId, userId, { customerId, date: today, lines: [tradeLine] } as never, "draft");
const newBankTransaction = (userId = owner) => bankTransactions.saveBankTransaction(businessId, userId, {
  bankAccountId, date: today, taxDate: today, type: "money_out", description: "Charges",
  lines: [{ accountId: expense, taxCodeId: "tax-out-of-scope", description: "Charges", amount: "5.00" }],
} as never, "draft");
const newBill = (userId = owner) => bills.savePurchaseInvoice(businessId, userId, {
  supplierId, supplierInvoiceNumber: `S-${randomUUID().slice(0, 8)}`, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [purchaseLine],
} as never, "draft");

const ownerRow = () => getSystemDb().select().from(users).all().find((u) => u.id === owner)!;
const auditFor = (action: string) => Audit.listAuditEvents({ action, pageSize: 200 }).rows.filter((r) => r.targetId === owner);
const dubaiToday = () => Plans.trialLastDayForLength(1);
const dubaiDayOffset = (days: number) => addDaysIso(dubaiToday(), days);

const READ_ONLY = /ACCOUNT_READ_ONLY: This account is read-only\./;

function putOnTrial(lastDay: string) {
  return T.updateAccountPlan(owner, { planKey: "trial", trialLastDay: lastDay }, platformAdmin);
}

// ------------------------------------------------------------------ migration

test("v12: existing accounts stay Custom and active with their limits and modules untouched", () => {
  const db = new Database(":memory:");
  for (const migration of systemMigrations.filter((m) => m.version <= 11)) migration.up(db);
  const now = Date.now();
  const add = (id: string, maxBusinesses: number, maxUsers: number, modules: string | null, status = "active") =>
    db.prepare(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, status, is_tenant_admin, max_businesses, max_users, allowed_modules_json) VALUES (?, ?, ?, 1, ?, ?, ?, 1, ?, ?, ?)`)
      .run(id, id, `${id}@v12.test`, now, now, status, maxBusinesses, maxUsers, modules);
  add("wide", 40, 200, null);
  add("narrow", 1, 1, JSON.stringify(["sales", "settings"]));
  add("suspended", 3, 5, null, "suspended");
  const before = db.prepare(`SELECT id, status, max_businesses, max_users, allowed_modules_json FROM "user" ORDER BY id`).all();
  systemMigrations.find((m) => m.version === 12)!.up(db);
  // Idempotent: a second run (e.g. a partially applied migration) changes nothing.
  systemMigrations.find((m) => m.version === 12)!.up(db);
  const after = db.prepare(`SELECT id, status, max_businesses, max_users, allowed_modules_json FROM "user" ORDER BY id`).all();
  assert.deepEqual(after, before, "limits, modules and suspension unchanged");
  for (const row of db.prepare(`SELECT plan_key, account_status, trial_ends_at FROM "user"`).all() as { plan_key: string; account_status: string; trial_ends_at: string | null }[]) {
    assert.deepEqual(row, { plan_key: "custom", account_status: "active", trial_ends_at: null });
    const state = Plans.resolveAccountState({ planKey: row.plan_key, accountStatus: row.account_status, trialEndsAt: row.trial_ends_at });
    assert.equal(state.readOnly, false);
    assert.equal(state.documentCap, null);
    assert.equal(Plans.accountBannerText(state), null, "no banner for existing accounts");
  }
  assert.throws(() => db.prepare(`UPDATE "user" SET plan_key = 'gold'`).run(), /CHECK constraint/);
  assert.throws(() => db.prepare(`UPDATE "user" SET account_status = 'paused'`).run(), /CHECK constraint/);
  db.close();

  // The live database is on v12 and the seeded owner behaves as before.
  assert.equal((sys.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number }).v, 12);
  const access = P.getBusinessAccess(businessId, owner)!;
  assert.equal(access.readOnly, false);
  assert.equal(access.account.planKey, "custom");
  assert.ok(P.hasActionPermission(businessId, owner, "sales", "create"));
});

// ------------------------------------------------------------------ plans

test("applying each plan sets its limits and modules; Custom keeps hand-set ones", () => {
  T.updateTenantQuotas(owner, { maxBusinesses: 7, maxUsers: 9 }, platformAdmin);
  T.updateTenantModules(owner, ["sales", "reports"], platformAdmin);
  for (const key of ["solo", "business", "plus", "trial"] as const) {
    T.updateAccountPlan(owner, { planKey: key }, platformAdmin);
    const row = ownerRow();
    const plan = Plans.PLANS[key];
    assert.equal(row.planKey, key);
    assert.equal(row.maxBusinesses, plan.maxBusinesses, `${key}: businesses`);
    assert.equal(row.maxUsers, plan.maxUsers, `${key}: users`);
    const modules = row.allowedModulesJson ? JSON.parse(row.allowedModulesJson) : [...P.moduleKeys];
    assert.deepEqual([...modules].sort(), [...(plan.modules ?? P.moduleKeys)].sort(), `${key}: modules`);
    assert.equal(row.accountStatus, key === "trial" ? "trialing" : "active");
    assert.equal(Boolean(row.trialEndsAt), key === "trial");
    // Only Custom is edited by hand.
    assert.throws(() => T.updateTenantQuotas(owner, { maxBusinesses: 2, maxUsers: 2 }, platformAdmin), /Choose Custom/);
    assert.throws(() => T.updateTenantModules(owner, ["sales"], platformAdmin), /Choose Custom/);
  }
  assert.deepEqual(Plans.PLANS.trial.modules!.includes("payroll"), false, "trial has every module but payroll");
  assert.deepEqual([...Plans.PLANS.solo.modules!].sort(), ["accounting", "banking", "purchases", "reports", "sales", "settings"]);
  assert.ok(["inventory", "projects", "einvoicing"].every((m) => Plans.PLANS.business.modules!.includes(m as never)));
  // A plan's modules reach the access check (trial: no payroll).
  assert.equal(P.getBusinessAccess(businessId, owner)!.modules.includes("payroll"), false);

  // Back to Custom: the last limits stay and are editable again.
  T.updateAccountPlan(owner, { planKey: "custom" }, platformAdmin);
  const custom = ownerRow();
  assert.deepEqual([custom.planKey, custom.accountStatus, custom.trialEndsAt, custom.maxBusinesses, custom.maxUsers], ["custom", "active", null, 1, 2]);
  T.updateTenantQuotas(owner, { maxBusinesses: 1000, maxUsers: 100 }, platformAdmin);
  T.updateTenantModules(owner, [...P.moduleKeys], platformAdmin);
  assert.throws(() => T.updateAccountPlan(owner, { planKey: "gold" }, platformAdmin), /Choose a plan/);
  assert.throws(() => T.updateAccountPlan(owner, { planKey: "solo" }, owner), /PERMISSION_DENIED/);
  assert.throws(() => T.updateAccountPlan(teamMember, { planKey: "solo" }, platformAdmin), /account owners only/);
  assert.throws(() => T.updateAccountPlan(owner, { planKey: "trial", trialLastDay: "2026-02-30" }, platformAdmin), /valid last day/);
});

test("creating an account on a plan: Custom by default, a 2-day trial ends after tomorrow (Dubai)", async () => {
  const custom = await T.createTenantAccount({ name: "Custom Co", email: `custom-${randomUUID().slice(0, 6)}@saas.test`, password: "password123", maxBusinesses: 4, maxUsers: 6 }, platformAdmin);
  const customRow = getSystemDb().select().from(users).all().find((u) => u.id === custom.id)!;
  assert.deepEqual([customRow.planKey, customRow.accountStatus, customRow.trialEndsAt, customRow.maxBusinesses, customRow.maxUsers], ["custom", "active", null, 4, 6]);

  const trial = await T.createTenantAccount({ name: "Trial Co", email: `trial-${randomUUID().slice(0, 6)}@saas.test`, password: "password123", plan: "trial", trialDays: 2, maxBusinesses: 99 }, platformAdmin);
  const trialRow = getSystemDb().select().from(users).all().find((u) => u.id === trial.id)!;
  assert.deepEqual([trialRow.planKey, trialRow.accountStatus, trialRow.maxBusinesses, trialRow.maxUsers], ["trial", "trialing", 1, 2], "the plan wins over typed limits");
  const state = Plans.resolveAccountState(trialRow);
  assert.equal(state.trialLastDay, dubaiDayOffset(1));
  assert.equal(state.trialDaysLeft, 2);
  assert.equal(Plans.accountBannerText(state), "Trial · 2 days left");
  const created = Audit.listAuditEvents({ action: "account.created", pageSize: 50 }).rows.find((r) => r.targetId === trial.id)!;
  assert.equal(created.metadata?.plan, "trial");
  await assert.rejects(T.createTenantAccount({ name: "Bad", email: `bad-${randomUUID().slice(0, 6)}@saas.test`, password: "password123", plan: "trial", trialDays: 0 }, platformAdmin), /at least 1 day/);

  // The listing shows plan and trial end.
  const listed = T.listTenantsWithStats().find((r) => r.id === trial.id)!;
  assert.deepEqual([listed.plan.planKey, listed.plan.trialLastDay, listed.plan.readOnly], ["trial", dubaiDayOffset(1), false]);
});

// ------------------------------------------------------------------ trial clock

test("trial end: before, at and after the exact instant; the business day is Asia/Dubai", () => {
  // Last day 12 Dec (Dubai) → ends at 13 Dec 00:00 Dubai = 12 Dec 20:00 UTC.
  const endsAt = Plans.trialEndsAtForLastDay("2026-12-12");
  assert.equal(endsAt, "2026-12-12T20:00:00.000Z");
  assert.equal(Plans.trialLastDay(endsAt), "2026-12-12");
  const fields = { planKey: "trial", accountStatus: "trialing", trialEndsAt: endsAt };
  const at = (iso: string) => Plans.resolveAccountState(fields, Date.parse(iso));
  const justBefore = at("2026-12-12T19:59:59.999Z");
  assert.deepEqual([justBefore.readOnly, justBefore.trialDaysLeft], [false, 1], "23:59:59.999 Dubai on the last day: still open, last day");
  const exactly = at("2026-12-12T20:00:00.000Z");
  assert.deepEqual([exactly.readOnly, exactly.readOnlyReason, exactly.trialDaysLeft], [true, "trial_ended", 0], "at the exact instant: ended");
  assert.equal(at("2027-01-01T00:00:00.000Z").readOnly, true);
  // 12 Dec 18:00 UTC is still 12 Dec in UTC but 22:00 in Dubai; 12 Dec 21:00 UTC is already 13 Dec in Dubai.
  assert.equal(at("2026-12-12T18:00:00.000Z").readOnly, false);
  assert.equal(at("2026-12-12T21:00:00.000Z").readOnly, true);
  assert.equal(at("2026-12-10T08:00:00.000Z").trialDaysLeft, 3);
  assert.equal(Plans.accountReadOnlyMessage(exactly), "This account is read-only. Your trial ended on 12 Dec 2026.");
  assert.equal(Plans.accountBannerText(exactly), "Read-only · Trial ended 12 Dec 2026");
  assert.equal(Plans.accountBannerText(at("2026-12-03T00:00:00.000Z")), "Trial · 10 days left");

  // A 2-day trial started at 23:30 Dubai (19:30 UTC) ends after the next Dubai day, not the UTC one.
  assert.equal(Plans.trialLastDayForLength(2, Date.parse("2026-12-10T19:30:00.000Z")), "2026-12-11");
  assert.equal(Plans.trialLastDayForLength(2, Date.parse("2026-12-10T20:30:00.000Z")), "2026-12-12", "00:30 Dubai on 11 Dec is day one");
  assert.equal(Plans.trialLastDayForLength(14, Date.parse("2026-12-31T12:00:00.000Z")), "2027-01-13", "across the year end");

  // Manual read-only wins over a running trial and over Custom.
  assert.equal(Plans.resolveAccountState({ ...fields, accountStatus: "read_only" }, Date.parse("2026-12-01T00:00:00Z")).readOnlyReason, "read_only");
  assert.equal(Plans.accountReadOnlyMessage(Plans.resolveAccountState({ planKey: "custom", accountStatus: "read_only" })), "This account is read-only. Contact your platform administrator.");
  // A trial end on a non-trial plan is ignored; a garbage end never locks anyone out.
  assert.equal(Plans.resolveAccountState({ planKey: "solo", accountStatus: "active", trialEndsAt: "2000-01-01T00:00:00Z" }).readOnly, false);
  assert.equal(Plans.resolveAccountState({ planKey: "trial", accountStatus: "trialing", trialEndsAt: "not a date" }).readOnly, false);
  assert.equal(Plans.resolveAccountState({ planKey: "mystery", accountStatus: "weird" }).planKey, "custom");
});

test("the live access path flips exactly at trial_ends_at", () => {
  putOnTrial(dubaiDayOffset(5));
  const setEnd = (ms: number) => sys.prepare(`UPDATE "user" SET trial_ends_at = ? WHERE id = ?`).run(new Date(ms).toISOString(), owner);
  setEnd(Date.now() + 60_000);
  assert.equal(P.getBusinessAccess(businessId, owner)!.readOnly, false, "a minute before the end");
  assert.ok(P.hasActionPermission(businessId, owner, "sales", "create"));
  setEnd(Date.now() - 1);
  assert.equal(P.getBusinessAccess(businessId, owner)!.readOnly, true, "a millisecond after the end");
  assert.equal(P.hasActionPermission(businessId, owner, "sales", "create"), false);
  assert.equal(P.hasActionPermission(businessId, owner, "sales", "view"), true);
  assert.equal(P.hasActionPermission(businessId, owner, "sales", "export"), true);
  putOnTrial(dubaiDayOffset(5));
});

// ------------------------------------------------------------------ expired trial

test("an expired trial refuses every write path for owner and team; reads, PDFs and backups still work", async () => {
  // Fixtures made while writable.
  const draftInvoice = newInvoice();
  const postedInvoice = invoices.createInvoice(businessId, owner, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [salesLine] } as never, "post");
  const draftNote = creditNotes.saveCreditNote(businessId, owner, { customerId, sourceInvoiceId: postedInvoice, date: today, reason: "Damaged", lines: [salesLine] } as never, "draft");
  const job = Queue.enqueueJob(sqlite, { kind: "test.saas-read-only" });

  putOnTrial(dubaiDayOffset(-1));
  const access = P.getBusinessAccess(businessId, owner)!;
  assert.deepEqual([access.readOnly, access.account.readOnlyReason], [true, "trial_ended"]);
  assert.ok(Object.values(access.capabilities).every((actions) => actions.every((a) => a === "view" || a === "export")), "capabilities shrink to view/export");

  const refused: [string, () => unknown][] = [
    ["sales invoice", () => newInvoice()],
    ["sales quote", () => newQuote()],
    ["sales order", () => salesOrders.saveSalesOrder(businessId, owner, { customerId, date: today, lines: [tradeLine] } as never, "draft")],
    ["credit note", () => creditNotes.saveCreditNote(businessId, owner, { customerId, sourceInvoiceId: postedInvoice, date: today, lines: [salesLine] } as never, "draft")],
    ["post a draft credit note", () => creditNotes.postDraftCreditNote(businessId, owner, draftNote)],
    ["purchase quote", () => purchaseQuotes.savePurchaseQuote(businessId, owner, { supplierId, date: today, lines: [tradeLine] } as never, "draft")],
    ["purchase order", () => purchaseOrders.savePurchaseOrder(businessId, owner, { supplierId, date: today, lines: [tradeLine] } as never, "draft")],
    ["purchase invoice", () => newBill()],
    ["debit note", () => debitNotes.saveDebitNote(businessId, owner, { supplierId, date: today, lines: [purchaseLine] } as never, "draft")],
    ["receipt", () => receipts.createReceipt(businessId, owner, { customerId, invoiceId: postedInvoice, date: today, bankAccountId, amount: "1.00" } as never)],
    ["supplier payment", () => supplierPayments.createSupplierPayment(businessId, owner, { supplierId, date: today, bankAccountId, amount: "1.00" } as never)],
    ["delivery note", () => deliveryNotes.saveDeliveryNote(businessId, owner, { customerId, date: today, lines: [] } as never, "draft")],
    ["goods receipt", () => goodsReceipts.saveGoodsReceipt(businessId, owner, { supplierId, date: today, lines: [] } as never, "draft")],
    ["stock adjustment", () => stockAdjustments.saveStockAdjustment(businessId, owner, { date: today } as never, "draft")],
    ["bank transaction", () => newBankTransaction()],
    ["bank transfer", () => bankTransfers.createBankTransfer(businessId, owner, { date: today } as never)],
    ["cheque", () => pdcs.createPdc(businessId, owner, { direction: "receivable" } as never)],
    ["customer", () => customers.createCustomer(businessId, owner, { name: "Late", isActive: true })],
    ["void an invoice", () => invoices.voidInvoice(businessId, owner, postedInvoice)],
    ["delete a draft invoice", () => invoices.deleteInvoice(businessId, owner, draftInvoice)],
    ["settings: business profile", () => profile.updateBusinessProfile(businessId, owner, { legalName: "Renamed" } as never)],
    ["settings: PDF template", () => templates.saveDocumentTemplateSettings(businessId, owner, "standard", {})],
    ["saved report view", () => savedReports.saveCustomReportView(businessId, owner, { name: "Mine", reportType: "trial_balance", config: {} } as never)],
    ["rename business", () => B.renameBusiness(businessId, owner, "Renamed")],
    ["new business", () => B.createBusiness({ name: "Second", country: "AE", currency: "AED", financialYearStartMonth: 1 }, owner)],
    ["team member reactivated", () => M.toggleUserSuspension(businessId, owner, teamMember, "active")],
  ];
  for (const [label, run] of refused) assert.throws(run, READ_ONLY, label);

  // Async write paths: invites, team members, backup import (a business import), email.
  await assert.rejects(M.inviteBusinessUser(businessId, owner, { email: `late-${randomUUID().slice(0, 6)}@saas.test`, sendEmail: false }), READ_ONLY, "invite");
  await assert.rejects(M.createAndAddBusinessUser(businessId, owner, { name: "Late", email: `late2-${randomUUID().slice(0, 6)}@saas.test`, password: "password123", role: "standard" }), READ_ONLY, "add user");
  await assert.rejects(Backup.importBusinessBackup(Buffer.from("not a zip"), owner), READ_ONLY, "backup import");
  await assert.rejects(sendEmail(businessId, owner, { to: [{ email: "x@example.com" }], subject: "Hi", bodyHtml: "<p>Hi</p>", relatedEntityType: "sales_invoice", relatedEntityId: postedInvoice } as never), READ_ONLY, "email");

  const composed = await sendDocumentEmail({ userId: owner, userEmail: null, businessName: "Northstar", businessCurrency: "AED" }, businessId, "sales-invoice", postedInvoice, "INV", {});
  assert.match(String((composed as { error?: string }).error), /trial ended on/, "compose window gets the plain message");

  // A team member is held back the same way.
  assert.throws(() => newQuote(teamMember), READ_ONLY, "team member");
  assert.equal(P.getBusinessAccess(businessId, teamMember)!.readOnly, true);

  // Route handlers: writes refused with the account's message, reads and downloads pass.
  assert.match(ApiAuth.readOnlyRefusal(access, { action: "create" }) ?? "", /trial ended on/);
  assert.match(ApiAuth.readOnlyRefusal(access, { action: "export", write: true }) ?? "", /read-only/, "email route");
  assert.equal(ApiAuth.readOnlyRefusal(access, { action: "export" }), null, "PDF route");
  assert.equal(ApiAuth.readOnlyRefusal(access, { action: "view" }), null);
  assert.equal(ApiAuth.readOnlyRefusal(access, {}), null, "backup route (requireAdmin, no action)");

  // Reads, reports, PDFs and the backup download still work.
  assert.ok(invoices.getInvoice(businessId, owner, postedInvoice));
  assert.ok(invoices.listInvoices(businessId, owner).length > 0);
  assert.ok(reports.getTrialBalance(businessId, owner));
  assert.ok(M.listBusinessUsers(businessId, owner).length > 0, "the team list stays visible");
  const pdf = await generateDocumentPdf(businessId, owner, "Northstar", "AED", "sales-invoice", postedInvoice);
  assert.equal(pdf.pdf.subarray(0, 4).toString(), "%PDF");
  const backup = await Backup.exportBusinessBackup(businessId, owner);
  assert.ok(backup.byteLength > 1000, "backup download");

  // Taking access away still works: suspending a team member. The owner may
  // also archive and restore the business (owner decision; rename stays refused).
  M.toggleUserSuspension(businessId, owner, teamMember, "suspended");
  B.archiveBusiness(businessId, owner);
  B.unarchiveBusiness(businessId, owner);

  // Background jobs wait, not fail.
  Runner.registerJobHandler("test.saas-read-only", () => {});
  Runner.noteJobEnqueued(businessId);
  await Runner.runBackgroundTick(Date.now() + 1000);
  assert.deepEqual(sqlite.prepare("SELECT status, attempts FROM background_jobs WHERE id = ?").get(job), { status: "pending", attempts: 0 }, "job stays pending");
  assert.equal(DB.isBusinessRunnable(DB.getBusinessDbForSystem(businessId).business), false);

  // The platform admin can still write.
  const adminInvoice = newInvoice(platformAdmin);
  assert.ok(adminInvoice, "platform admin creates while read-only");
  assert.equal(P.getBusinessAccess(businessId, platformAdmin)!.readOnly, false);

  // Extending the trial restores writes and lets the queued job run.
  const extended = putOnTrial(dubaiDayOffset(3));
  assert.equal(extended.state.readOnly, false);
  assert.ok(newInvoice(), "writes again");
  M.toggleUserSuspension(businessId, owner, teamMember, "active");
  assert.ok(newQuote(teamMember), "team member writes again");
  await Runner.runBackgroundTick(Date.now() + 1000);
  assert.equal((sqlite.prepare("SELECT status FROM background_jobs WHERE id = ?").get(job) as { status: string }).status, "done", "job ran once writable");
});

test("read-only switch and back; a lapsed trial stays read-only until extended", () => {
  putOnTrial(dubaiDayOffset(3));
  T.updateAccountPlan(owner, { planKey: "solo" }, platformAdmin);
  let state = T.setAccountReadOnly(owner, true, platformAdmin);
  assert.deepEqual([state.readOnly, state.readOnlyReason, ownerRow().accountStatus], [true, "read_only", "read_only"]);
  assert.throws(() => newInvoice(), /Contact your platform administrator/);
  assert.equal(P.getBusinessAccess(businessId, owner)!.readOnly, true);
  // Changing the plan does not lift the switch.
  T.updateAccountPlan(owner, { planKey: "plus" }, platformAdmin);
  assert.equal(ownerRow().accountStatus, "read_only");
  assert.throws(() => newInvoice(), READ_ONLY);
  state = T.setAccountReadOnly(owner, false, platformAdmin);
  assert.deepEqual([state.readOnly, ownerRow().accountStatus], [false, "active"]);
  assert.ok(newInvoice());

  // On a lapsed trial "make active" leaves it read-only (trial ended) until the end moves.
  putOnTrial(dubaiDayOffset(-2));
  T.setAccountReadOnly(owner, true, platformAdmin);
  state = T.setAccountReadOnly(owner, false, platformAdmin);
  assert.deepEqual([ownerRow().accountStatus, state.readOnly, state.readOnlyReason], ["trialing", true, "trial_ended"]);
  // Changing only the trial's last day is a trial change.
  putOnTrial(dubaiToday());
  assert.equal(P.getBusinessAccess(businessId, owner)!.readOnly, false, "last day today: open until midnight Dubai");
  assert.equal(P.getBusinessAccess(businessId, owner)!.account.trialDaysLeft, 1);
});

test("audit events for every plan change", () => {
  const changed = auditFor("account.plan_changed");
  assert.ok(changed.length >= 6, "plan changes recorded");
  const toSolo = changed.find((e) => (e.metadata?.to as { plan: string }).plan === "solo")!;
  assert.equal(toSolo.actorUserId, platformAdmin);
  assert.equal(toSolo.actorKind, "platform_admin");
  assert.deepEqual((toSolo.metadata?.to as { maxBusinesses: number }).maxBusinesses, 1);
  const trialChanges = auditFor("account.trial_changed");
  assert.ok(trialChanges.length >= 2, "trial date changes recorded");
  assert.ok(trialChanges.every((e) => (e.metadata?.from as { plan: string }).plan === "trial"));
  assert.ok(auditFor("account.read_only").length >= 2);
  assert.ok(auditFor("account.writable").length >= 2);
  assert.ok(auditFor("account.limits_changed").length >= 1);
  assert.equal(Audit.auditActionLabel("account.plan_changed"), "Account plan changed");
});

// ------------------------------------------------------------------ document caps

test("trial document caps: 49 → 50 allowed, 51 refused, per type; deleting a draft frees one, voiding does not", () => {
  putOnTrial(dubaiDayOffset(10));
  const cap = Plans.PLANS.trial.documentCapPerType!;
  assert.equal(cap, 50);
  const count = (table: string) => (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  const kinds: [string, () => string][] = [
    ["sales_invoices", () => newInvoice()],
    ["sales_quotes", () => newQuote()],
    ["bank_transactions", () => newBankTransaction()],
    ["purchase_invoices", () => newBill()],
  ];
  for (const [table, create] of kinds) {
    while (count(table) < cap - 1) create();
    assert.equal(count(table), 49);
    const fiftieth = create();
    assert.ok(fiftieth, `${table}: the 50th is allowed`);
    assert.equal(count(table), 50);
    assert.throws(create, new RegExp(`DOCUMENT_LIMIT: The trial includes up to 50 ${Caps.CAPPED_DOCUMENT_TABLES[table as keyof typeof Caps.CAPPED_DOCUMENT_TABLES]}\\.`), `${table}: the 51st is refused`);
    assert.equal(count(table), 50, `${table}: nothing half-written`);
  }
  // Another type is not affected by a full one.
  assert.ok(salesOrders.saveSalesOrder(businessId, owner, { customerId, date: today, lines: [tradeLine] } as never, "draft"));

  // Deleting a draft frees a slot; voiding does not.
  const draft = one<{ id: string }>("SELECT id FROM sales_invoices WHERE document_status = 'draft' ORDER BY created_at DESC LIMIT 1").id;
  invoices.deleteInvoice(businessId, owner, draft);
  assert.ok(newInvoice(), "a deleted draft makes room");
  assert.throws(() => newInvoice(), /DOCUMENT_LIMIT/);
  const posted = one<{ id: string }>("SELECT id FROM sales_invoices WHERE document_status = 'posted' ORDER BY created_at DESC LIMIT 1").id;
  invoices.voidInvoice(businessId, owner, posted);
  assert.throws(() => newInvoice(), /DOCUMENT_LIMIT/, "a void invoice still counts");
  // Editing an existing document is not creating one.
  const editable = one<{ id: string }>("SELECT id FROM sales_quotes WHERE document_status = 'draft' LIMIT 1").id;
  assert.ok(salesQuotes.saveSalesQuote(businessId, owner, { customerId, date: today, subject: "Edited", lines: [tradeLine] } as never, "draft", editable));
  // The cap applies to the platform admin too (change the plan to lift it).
  assert.throws(() => newInvoice(platformAdmin), /DOCUMENT_LIMIT/);

  // Not applied to other plans.
  for (const planKey of ["solo", "business", "plus", "custom"] as const) {
    T.updateAccountPlan(owner, { planKey }, platformAdmin);
    assert.equal(AccountState.accountStateForBusiness(businessId).documentCap, null, planKey);
  }
  assert.ok(newInvoice(), "51st invoice on Custom");
  assert.ok(newBankTransaction(), "51st bank transaction on Custom");
  assert.ok(Caps.isCappedDocumentTable("receipts"));
  assert.throws(() => Caps.assertDocumentCapacity(businessId, sqlite, "customers"), /Unknown document type/);
});

test("every insert into a capped document table checks the cap first (source scan)", () => {
  const capped = Object.keys(Caps.CAPPED_DOCUMENT_TABLES);
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : full.endsWith(".ts") || full.endsWith(".tsx") ? [full] : [];
  });
  const literal = new RegExp(`INSERT\\s+(?:OR\\s+\\w+\\s+)?INTO\\s+"?(${capped.join("|")})"?[\\s(]`, "g");
  const dynamic = /INSERT\s+INTO\s+"?\$\{([^}]+)\}/g;
  // Inserts that are not a user creating a document, or that go through a checked caller.
  const allowed: Record<string, string> = {
    "src/modules/migration/manager-importer.ts": "Manager.io import builds a new business wholesale; the imported documents then count toward the cap",
  };
  const dynamicKnown: Record<string, string> = {
    "src/modules/documents/engine/document-sql.ts#table": "insertRow/insertLineRows themselves; their callers are checked below",
    "src/modules/settlement/settlement-service.ts#config.allocationTable": "allocation rows, not documents",
    "src/core/versioning/revision-engine.ts#config.lineTable": "revision lines",
    "src/core/versioning/revision-engine.ts#config.headerTable": "revision header; createDocumentRevision's caller is checked below",
    "src/core/db/business-migrations.ts#MIGRATION_TABLE": "migration history",
    "src/core/db/migrations/runner.ts#MIGRATION_TABLE": "migration history",
  };
  // Owned by another change in flight; see the report for the call to add.
  const external: Record<string, string> = {
    "src/modules/settlement/settlement-service.ts#config.paymentTable": "receipts / supplier payments",
    "src/modules/settlement/party-credit-service.ts#refundTable": "customer / supplier refunds",
  };
  const checkedCalls: [string, string][] = [
    ["src/modules/documents/engine/trade-document-engine.ts", "insertRow(sqlite, config.table"],
    ["src/modules/documents/engine/stock-document-engine.ts", "insertRow(sqlite, config.table"],
    ["src/modules/documents/engine/trade-document-engine.ts", "createDocumentRevision(sqlite"],
  ];

  /** The statement-level function around `offset` checks the cap before it. */
  const guardedAt = (file: string, source: string, offset: number) => {
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const top = ast.statements.find((s) => s.getStart(ast) <= offset && offset < s.getEnd());
    if (!top) return false;
    const before = source.slice(top.getStart(ast), offset);
    return /assertDocumentCapacity\(/.test(before);
  };

  const problems: string[] = [];
  const seenExternal: string[] = [];
  let checked = 0;
  for (const file of [...files("src/modules"), ...files("src/core")]) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(literal)) {
      if (allowed[file]) continue;
      checked++;
      if (!guardedAt(file, source, match.index!)) problems.push(`${file}: INSERT INTO ${match[1]} without assertDocumentCapacity`);
    }
    for (const match of source.matchAll(dynamic)) {
      const key = `${file}#${match[1].trim()}`;
      if (dynamicKnown[key]) continue;
      if (external[key]) {
        seenExternal.push(key);
        continue;
      }
      problems.push(`${key}: unknown dynamic insert; add it to the list or check the cap`);
    }
    for (const call of ["insertRow(", "createDocumentRevision("]) {
      for (const match of source.matchAll(new RegExp(`(?<!function )${call.replace("(", "\\(")}`, "g"))) {
        const line = source.slice(match.index!, source.indexOf("\n", match.index!));
        if (!checkedCalls.some(([f, text]) => f === file && line.startsWith(text))) problems.push(`${file}: ${line.trim()} is not a known, checked call`);
      }
    }
  }
  for (const [file, text] of checkedCalls) {
    const source = readFileSync(file, "utf8");
    const offset = source.indexOf(text);
    assert.ok(offset > 0, `${file}: ${text} not found`);
    checked++;
    if (!guardedAt(file, source, offset)) problems.push(`${file}: ${text} without assertDocumentCapacity`);
  }
  assert.deepEqual(problems, []);
  assert.ok(checked >= 11, `checked ${checked} create paths`);
  assert.deepEqual(seenExternal.sort(), Object.keys(external).sort(), "the external create paths are still where the report says");
});

test("receipts, supplier payments and refunds check the cap", () => {
  const settlement = readFileSync("src/modules/settlement/settlement-service.ts", "utf8");
  const credit = readFileSync("src/modules/settlement/party-credit-service.ts", "utf8");
  assert.ok(/assertDocumentCapacity\(/.test(settlement.slice(0, settlement.indexOf("INSERT INTO ${config.paymentTable}"))), "receipts and supplier payments");
  assert.ok(/assertDocumentCapacity\(/.test(credit.slice(0, credit.indexOf("INSERT INTO ${refundTable}"))), "refunds");
});

// ------------------------------------------------------------------ watermark

/** Every string a react-pdf element tree prints (function components expanded). */
function printedText(node: unknown, out: string[] = []): string[] {
  if (node === null || node === undefined || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) printedText(child, out);
    return out;
  }
  const element = node as { type?: unknown; props?: Record<string, unknown> };
  if (typeof element.type === "function") {
    try {
      return printedText((element.type as (props: unknown) => unknown)(element.props ?? {}), out);
    } catch {
      return out;
    }
  }
  return printedText(element.props?.children, out);
}

test("TRIAL watermark on every renderer for trial accounts, absent otherwise", () => {
  const invoiceId = one<{ id: string }>("SELECT id FROM sales_invoices WHERE document_status = 'posted' LIMIT 1").id;
  const draftId = one<{ id: string }>("SELECT id FROM sales_invoices WHERE document_status = 'draft' LIMIT 1").id;
  const settingsFor = (templateType: string) => templateSettingsSchema.parse({ ...templates.getDocumentTemplateSettings(businessId, owner, "sales-invoice", invoiceId), templateType });

  for (const trial of [true, false]) {
    T.updateAccountPlan(owner, { planKey: trial ? "trial" : "custom", trialLastDay: trial ? dubaiDayOffset(5) : null }, platformAdmin);
    const label = trial ? "trial" : "custom";
    const { data } = Extractor.buildDocumentTemplateData(businessId, owner, "Northstar", "AED", "sales-invoice", invoiceId);
    assert.equal(Boolean(data.trial), trial, `${label}: data flag`);
    const variant = Extractor.resolveDocumentVariant("sales-invoice", settingsFor("modern"), data);
    const has = (text: string) => /\bTRIAL\b/.test(text);

    // Standard designs (react-pdf): modern, classic, minimal.
    for (const [name, Component] of [["modern", ModernDocumentTemplate], ["classic", ClassicDocumentTemplate], ["minimal", MinimalDocumentTemplate]] as const) {
      const tree = (Component as (p: unknown) => unknown)({ data, settings: settingsFor(name), variant });
      assert.equal(has(printedText(tree).join(" ")), trial, `${label}: ${name}`);
    }
    // Designer and Blocks designs (HTML printed by Chromium).
    const blocks = renderLayoutDocument(STARTING_LAYOUT, { data, variant, settings: settingsFor("layout") });
    assert.equal(blocks.includes("data-watermark") && has(blocks), trial, `${label}: blocks`);
    const designer = renderLayoutDocument(designToLayout(parseDesign(undefined)), { data, variant, settings: settingsFor("designer") });
    assert.equal(designer.includes("data-watermark") && has(designer), trial, `${label}: designer`);
    // Custom HTML: added even though the template does not print it.
    const custom = composeHtmlTemplate("<html><body><h1>{{invoiceNumber}}</h1></body></html>", data, settingsFor("custom-html"));
    assert.equal(custom.includes("data-watermark") && has(custom), trial, `${label}: custom html`);
    assert.ok(!trial || custom.indexOf("data-watermark") < custom.indexOf("</body>"), "inside the body");
    // Statements.
    const statement = ClassicStatementDocument({ data: { companyName: "Northstar", statementDate: today, totalOutstanding: ["0"], lines: [], trial: data.trial }, settings: settingsFor("classic") } as never);
    assert.equal(has(printedText(statement).join(" ")), trial, `${label}: statement`);

    // A draft keeps saying DRAFT, with TRIAL under it on a trial.
    const draft = Extractor.buildDocumentTemplateData(businessId, owner, "Northstar", "AED", "sales-invoice", draftId).data;
    assert.equal(documentWatermark(draft.status, "", draft.trial), trial ? "DRAFT\nTRIAL" : "DRAFT");
  }
  assert.equal(documentWatermark("posted", "COPY", true), "TRIAL", "trial wins over the business's own text");
  assert.equal(documentWatermark("posted", "COPY", false), "COPY");
  assert.equal(documentWatermark("void", undefined, true), "VOID\nTRIAL");
});

test("trial PDFs render through the real pipeline (React-PDF and the template preview)", async () => {
  T.updateAccountPlan(owner, { planKey: "trial", trialLastDay: dubaiDayOffset(5) }, platformAdmin);
  const invoiceId = one<{ id: string }>("SELECT id FROM sales_invoices WHERE document_status = 'posted' LIMIT 1").id;
  const pdf = await generateDocumentPdf(businessId, owner, "Northstar", "AED", "sales-invoice", invoiceId);
  assert.equal(pdf.pdf.subarray(0, 4).toString(), "%PDF");
  T.updateAccountPlan(owner, { planKey: "custom" }, platformAdmin);
  assert.equal(AccountState.isTrialBusiness(businessId), false);
});

test("business shell banner text: trial days left, read-only, nothing for active accounts", () => {
  T.updateAccountPlan(owner, { planKey: "trial", trialLastDay: dubaiDayOffset(8) }, platformAdmin);
  assert.equal(Plans.accountBannerText(P.getBusinessAccess(businessId, owner)!.account), "Trial · 9 days left");
  T.setAccountReadOnly(owner, true, platformAdmin);
  assert.equal(Plans.accountBannerText(P.getBusinessAccess(businessId, owner)!.account), "Read-only");
  T.setAccountReadOnly(owner, false, platformAdmin);
  T.updateAccountPlan(owner, { planKey: "custom" }, platformAdmin);
  assert.equal(Plans.accountBannerText(P.getBusinessAccess(businessId, owner)!.account), null);
  // The platform admin's own businesses are never restricted.
  assert.equal(AccountState.accountStateForUser({ isSuperAdmin: true, planKey: "trial", accountStatus: "read_only", trialEndsAt: null }).readOnly, false);
  assert.equal(MP.assertAccountWritable(businessId, owner), undefined);
});

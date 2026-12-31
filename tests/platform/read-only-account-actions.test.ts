import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import ts from "typescript";

// Verification fixes after the SaaS groundwork: server actions return { error }
// instead of crashing on a refusal (read-only account), taking access away on
// a read-only account, suspension reaching archived businesses, cheque
// clearing under a document cap, route error codes, the plan's forbidden page,
// archive/delete on a read-only account, e-invoicing jobs on a read-only account.

// Server actions read the session through next/headers: run them inside a
// minimal request scope (Next's own async storages) with a stubbed session.
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external.js");
const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external.js");

const { getSystemDb, getSystemSqlite } = await import("../../src/core/db/system");
const { authAccounts, businesses, users } = await import("../../src/core/db/system-schema");
const { auth } = await import("../../src/core/auth/auth");
const { getTrustedOrigins } = await import("../../src/core/config/app-url");
const DB = await import("../../src/core/db/business");
const B = await import("../../src/core/businesses/business-service");
const T = await import("../../src/core/admin/tenant-service");
const Plans = await import("../../src/core/admin/plans");
const { addDaysIso } = await import("../../src/core/dates");
const { getBusinessTodayIso } = await import("../../src/core/format");
const M = await import("../../src/core/permissions/membership-service");
const P = await import("../../src/core/permissions/permissions");
const Runner = await import("../../src/core/jobs/runner");
const Queue = await import("../../src/core/jobs/job-queue");
const { actionErrorMessage } = await import("../../src/lib/action-result");
const PermissionActions = await import("../../src/modules/permissions/actions");
const BankingActions = await import("../../src/modules/banking/actions");
const ProjectActions = await import("../../src/modules/projects/actions");
const CustomerActions = await import("../../src/modules/customers/actions");
const HistoryActions = await import("../../src/modules/history/actions");
const RefundActions = await import("../../src/modules/settlement/refund-actions");
const PartyCreditActions = await import("../../src/modules/settlement/party-credit-actions");
const RecordPaymentActions = await import("../../src/modules/settlement/record-payment-actions");
const BusinessActions = await import("../../src/app/businesses/actions");
const SalesQuoteActions = await import("../../src/modules/sales-quotes/actions");
const SalesOrderActions = await import("../../src/modules/sales-orders/actions");
const InvoiceActions = await import("../../src/modules/sales-invoices/actions");
const CancelActions = await import("../../src/modules/documents/refund-or-cancel-actions");
const CreditNoteActions = await import("../../src/modules/sales-credit-notes/actions");
const PurchaseQuoteActions = await import("../../src/modules/purchase-quotes/actions");
const PurchaseOrderActions = await import("../../src/modules/purchase-orders/actions");
const PurchaseInvoiceActions = await import("../../src/modules/purchase-invoices/actions");
const DebitNoteActions = await import("../../src/modules/debit-notes/actions");
const ImportRoute = await import("../../src/app/api/businesses/import/route");
const ForbiddenPage = (await import("../../src/app/b/[businessId]/forbidden/page")).default;
const { PermissionDenied } = await import("../../src/components/permission-denied");
const customers = await import("../../src/modules/customers/customer-service");
const receipts = await import("../../src/modules/receipts/receipt-service");
const pdcs = await import("../../src/modules/banking/pdc-service");
const EInvoiceOutbox = await import("../../src/modules/einvoicing/outbox/document-service");
const { seedDemoData } = await import("../../src/core/db/seed");

const basics = (name: string) => ({ name, country: "AE", currency: "AED", financialYearStartMonth: 1 });

function seedUser(label: string, options: { owner?: boolean; superAdmin?: boolean } = {}) {
  const id = `${label}-${randomUUID().slice(0, 8)}`;
  const now = new Date();
  getSystemDb().insert(users).values({
    id, name: label, email: `${id}@readonly.test`, emailVerified: true, createdAt: now, updatedAt: now,
    isSuperAdmin: Boolean(options.superAdmin), status: "active", maxBusinesses: 10, maxUsers: 20, isTenantAdmin: Boolean(options.owner),
  }).run();
  getSystemDb().insert(authAccounts).values({ id: randomUUID(), accountId: id, providerId: "credential", userId: id, password: "hashed", createdAt: now, updatedAt: now }).run();
  return { id, email: `${id}@readonly.test` };
}

const superAdmin = seedUser("root", { superAdmin: true });
const origin = getTrustedOrigins()[0] ?? "http://localhost:3000";

let signedIn: string | null = null;
(auth.api as unknown as { getSession: () => Promise<unknown> }).getSession = async () =>
  signedIn ? { user: { id: signedIn, name: signedIn, email: `${signedIn}@readonly.test`, status: "active" }, session: { id: "s", userId: signedIn } } : null;

/** Runs `fn` as a server action / route handler of `userId`. */
function as<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  signedIn = userId;
  const workStore = { route: "/test", incrementalCache: {}, forceStatic: false, dynamicShouldError: false };
  const requestStore = { type: "request", phase: "action", headers: new Headers({ origin }) };
  return workAsyncStorage.run(workStore as never, () => workUnitAsyncStorage.run(requestStore as never, fn));
}

const READ_ONLY_TEXT = /^This account is read-only\./;
const membershipOf = (businessId: string, userId: string) =>
  getSystemSqlite().prepare("SELECT id, status FROM business_memberships WHERE business_id = ? AND user_id = ?").get(businessId, userId) as { id: string; status: string } | undefined;

// ---------------------------------------------------------------- 1. Settings → Users on a read-only account

test("1. read-only account: every Users action returns a plain { error }; suspend and remove still work", async () => {
  const owner = seedUser("ro-owner", { owner: true });
  const business = B.createBusiness(basics("Read Only Users LLC"), owner.id);
  const leaving = await M.createAndAddBusinessUser(business.id, owner.id, { name: "Leaving", email: `leaving-${randomUUID().slice(0, 6)}@readonly.test`, password: "password123", modules: ["sales"] });
  const removed = await M.createAndAddBusinessUser(business.id, owner.id, { name: "Removed", email: `removed-${randomUUID().slice(0, 6)}@readonly.test`, password: "password123", modules: ["sales"] });
  const coAdmin = await M.createAndAddBusinessUser(business.id, owner.id, { name: "Co Admin", email: `coadmin-${randomUUID().slice(0, 6)}@readonly.test`, password: "password123", role: "administrator" });
  const standard = await M.createAndAddBusinessUser(business.id, owner.id, { name: "Standard", email: `standard-${randomUUID().slice(0, 6)}@readonly.test`, password: "password123", modules: ["sales"] });
  T.setAccountReadOnly(owner.id, true, superAdmin.id);

  // Adding people or changing what they can do: refused with the plain read-only message, never thrown.
  const refused = await as(owner.id, async () => [
    ["invite", await PermissionActions.inviteBusinessUserAction(business.id, { email: `new-${randomUUID().slice(0, 6)}@readonly.test`, sendEmail: false })],
    ["invitation link", await PermissionActions.createInvitationLinkAction(business.id, leaving.userId)],
    ["reset link", await PermissionActions.createPasswordResetLinkAction(business.id, leaving.userId)],
    ["resend invitation", await PermissionActions.resendInvitationAction(business.id, leaving.userId)],
    ["reset email", await PermissionActions.sendPasswordResetAction(business.id, leaving.userId)],
    ["change access", await PermissionActions.updateMembershipAction(business.id, membershipOf(business.id, leaving.userId)!.id, "administrator", ["sales"])],
  ] as const);
  for (const [label, result] of refused) {
    assert.match(String((result as { error?: string }).error), READ_ONLY_TEXT, label);
    assert.doesNotMatch(String((result as { error?: string }).error), /ACCOUNT_READ_ONLY/, `${label}: no internal code`);
  }
  assert.equal(membershipOf(business.id, leaving.userId)!.status, "active");

  // Taking access away works for the owner and for an administrator.
  assert.deepEqual(await as(owner.id, () => PermissionActions.toggleUserSuspensionAction(business.id, leaving.userId, "suspended")), { newStatus: "suspended" });
  assert.equal(membershipOf(business.id, leaving.userId)!.status, "suspended");
  assert.equal(P.getBusinessAccess(business.id, leaving.userId), null, "the departing employee is locked out");
  assert.deepEqual(await as(coAdmin.userId, () => PermissionActions.removeBusinessUserAction(business.id, membershipOf(business.id, removed.userId)!.id)), {});
  assert.equal(membershipOf(business.id, removed.userId), undefined);

  // Reactivating gives access back: refused while read-only.
  const reactivate = await as(owner.id, () => PermissionActions.toggleUserSuspensionAction(business.id, leaving.userId, "active"));
  assert.match(String(reactivate.error), READ_ONLY_TEXT);
  assert.equal(membershipOf(business.id, leaving.userId)!.status, "suspended");

  // A standard user is refused with a readable message, read-only or not.
  for (const readOnly of [true, false]) {
    T.setAccountReadOnly(owner.id, readOnly, superAdmin.id);
    const suspend = await as(standard.userId, () => PermissionActions.toggleUserSuspensionAction(business.id, coAdmin.userId, "suspended"));
    assert.equal(suspend.error, "Only a business administrator can do this.");
    const remove = await as(standard.userId, () => PermissionActions.removeBusinessUserAction(business.id, membershipOf(business.id, coAdmin.userId)!.id));
    assert.equal((remove as { error?: string }).error, "Only a business administrator can do this.");
  }
  assert.equal(membershipOf(business.id, coAdmin.userId)!.status, "active");

  // Writable again: reactivation works.
  assert.deepEqual(await as(owner.id, () => PermissionActions.toggleUserSuspensionAction(business.id, leaving.userId, "active")), { newStatus: "active" });

  // A suspended business still refuses taking access away (only the platform admin acts there).
  T.setBusinessSuspension(business.id, "suspended", superAdmin.id);
  const whileSuspended = await as(owner.id, () => PermissionActions.toggleUserSuspensionAction(business.id, leaving.userId, "suspended"));
  assert.ok(whileSuspended.error, "suspended business refuses");
  T.setBusinessSuspension(business.id, "active", superAdmin.id);
});

test("1b. guards that refuse inside other server actions come back as { error }, not a crash", async () => {
  const owner = seedUser("ro-guards", { owner: true });
  const business = B.createBusiness(basics("Read Only Guards LLC"), owner.id);
  T.setAccountReadOnly(owner.id, true, superAdmin.id);
  const results = await as(owner.id, async () => [
    ["bank transfer delete", await HistoryActions.deletePostedDocumentAction(business.id, "bank_transfer", "nope")],
    ["bank transaction", await BankingActions.saveBankTransactionAction(business.id, null, "draft", {})],
    ["statement import", await BankingActions.importStatementAction(business.id, "acc", "s.csv", "", {})],
    ["reconciliation", await BankingActions.startReconciliationAction(business.id, "acc", {})],
    ["project", await ProjectActions.createProjectAction(business.id, {})],
    ["project note", await ProjectActions.addProjectNoteAction(business.id, "p", {})],
    ["customer", await CustomerActions.createCustomerAction(business.id, {})],
    ["refund delete", await HistoryActions.deletePostedDocumentAction(business.id, "customer_refund", "r")],
    ["record payment", await RecordPaymentActions.getRecordPaymentContextAction(business.id, "receipt", "nope")],
    ["sales quote save", await SalesQuoteActions.saveSalesQuoteAction(business.id, null, {}, "draft")],
    ["invoice part", await InvoiceActions.salesInvoicePartAction(business.id, { orderId: "o" }, { mode: "remaining", value: "", amountIncludesVat: false })],
    ["sales quote duplicate", await SalesQuoteActions.duplicateSalesQuoteAction(business.id, "q")],
    ["sales order save", await SalesOrderActions.saveSalesOrderAction(business.id, null, {}, "draft")],
    ["sales order close", await SalesOrderActions.closeSalesOrderAction(business.id, "o")],
    ["invoice create", await InvoiceActions.createInvoiceAction(business.id, {}, "draft")],
    ["invoice update", await InvoiceActions.updateInvoiceAction(business.id, "i", {}, "draft")],
    ["invoice corrected copy", await CancelActions.refundOrCancelInvoiceAction(business.id, "sales", "i", { answer: "wrong", way: "void", reason: "Wrong address", quantities: [], amounts: [], startKey: "", reference: "", noteMinor: 0, freedMinor: 0, money: { to: "keep" } })],
    ["invoice void", await CancelActions.refundOrCancelInvoiceAction(business.id, "sales", "i", { answer: "cancelled", way: "void", reason: "", quantities: [], amounts: [], startKey: "", reference: "", noteMinor: 0, freedMinor: 0, money: { to: "keep" } })],
    ["bill debit note", await CancelActions.refundOrCancelInvoiceAction(business.id, "purchases", "i", { answer: "cancelled", way: "note", reason: "Wrong address", quantities: [], amounts: [], startKey: "", reference: "", noteMinor: 0, freedMinor: 0, money: { to: "keep" } })],
    ["refund of unused money", await PartyCreditActions.refundUnusedMoneyAction(business.id, "customer", { partyId: "c", currencyCode: "AED" }, { amount: "1", date: "2026-01-01", bankAccountId: "a" })],
    ["money from a supplier", await RefundActions.recordMoneyFromSupplierAction(business.id, { partyId: "s", currencyCode: "AED", date: "2026-01-01", bankAccountId: "a", amount: "1", lines: [], rest: { for: "other", accountId: "x" } })],
    ["credit note save", await CreditNoteActions.saveCreditNoteAction(business.id, null, {}, "draft")],
    ["credit note post", await CreditNoteActions.postDraftCreditNoteAction(business.id, "c")],
    ["purchase quote save", await PurchaseQuoteActions.savePurchaseQuoteAction(business.id, null, {}, "draft")],
    ["purchase order issue", await PurchaseOrderActions.issuePurchaseOrderAction(business.id, "o")],
    ["purchase order duplicate", await PurchaseOrderActions.duplicatePurchaseOrderAction(business.id, "o")],
    ["purchase invoice save", await PurchaseInvoiceActions.savePurchaseInvoiceAction(business.id, null, {}, "draft")],
    ["purchase invoice post", await PurchaseInvoiceActions.postPurchaseInvoiceAction(business.id, "p")],
    ["debit note save", await DebitNoteActions.saveDebitNoteAction(business.id, null, {}, "draft")],
  ] as const);
  for (const [label, result] of results) {
    assert.match(String((result as { error?: string }).error), READ_ONLY_TEXT, label);
  }
});

test("1c. no server action that returns { error } calls a refusing guard outside its try (source scan)", () => {
  const files = execSync(`grep -rlE "^['\\"]use server['\\"]" src`, { encoding: "utf8" }).trim().split("\n");
  const guard = /^(requirePermission|requireSavePermission|requireInputSavePermission|requireMutationPermission|requireSuperAdminForAction|assert[A-Z]\w*)$/;
  const problems: string[] = [];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    for (const node of ast.statements) {
      if (!ts.isFunctionDeclaration(node) || !node.body) continue;
      const text = node.body.getText(ast);
      if (!/return\s*\{\s*error|return failure\(|actionErrorMessage/.test(text)) continue;
      const visit = (n: ts.Node, inTry: boolean): void => {
        if (ts.isTryStatement(n)) {
          visit(n.tryBlock, true);
          if (n.catchClause) visit(n.catchClause, inTry);
          if (n.finallyBlock) visit(n.finallyBlock, inTry);
          return;
        }
        if (n !== node.body && ts.isFunctionLike(n)) return;
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && guard.test(n.expression.text) && !inTry) {
          problems.push(`${file}: ${node.name?.text} calls ${n.expression.text} outside try (line ${ast.getLineAndCharacterOfPosition(n.getStart(ast)).line + 1})`);
        }
        ts.forEachChild(n, (child) => visit(child, inTry));
      };
      visit(node.body, false);
    }
  }
  assert.deepEqual(problems, []);
});

// ---------------------------------------------------------------- 2. cheque clearing under a document cap

test("2. clearing a cheque creates a receipt that counts toward a document cap", async (t) => {
  const seeded = await seedDemoData();
  const owner = { id: seeded.admin.id };
  const business = seeded.business;
  const { sqlite } = DB.getBusinessDb(business.id, owner.id);
  // No plan caps documents any more (2026-12-18): the dormant cap is switched on for this test.
  const trialPlan = Plans.PLANS.trial;
  trialPlan.documentCapPerType = 50;
  t.after(() => {
    trialPlan.documentCapPerType = null;
  });
  const trialEndsAt = new Date(`${addDaysIso(getBusinessTodayIso(), 11)}T00:00:00.000+04:00`).toISOString();
  getSystemSqlite().prepare(`UPDATE "user" SET plan_key = 'trial', account_status = 'trialing', trial_ends_at = ? WHERE id = ?`).run(trialEndsAt, owner.id);
  const cap = Plans.PLANS.trial.documentCapPerType!;
  const customerId = customers.createCustomer(business.id, owner.id, { name: "Cheque Customer", isActive: true });
  const bank = sqlite.prepare("SELECT id, ledger_account_id FROM bank_accounts WHERE currency_code = 'AED' OR currency_code IS NULL LIMIT 1").get() as { id: string; ledger_account_id: string };
  const bankAccountId = bank.id;
  const today = getBusinessTodayIso();
  const count = () => (sqlite.prepare("SELECT COUNT(*) AS n FROM receipts").get() as { n: number }).n;
  const cheque = (n: number) => {
    const id = pdcs.createPdc(business.id, owner.id, {
      direction: "receivable", chequeNumber: `CAP-${n}`, issueDate: today, maturityDate: today, customerId, bankAccountId, amount: "10.00",
    });
    pdcs.depositPdc(business.id, owner.id, id, today);
    return id;
  };
  while (count() < cap - 1) receipts.createReceipt(business.id, owner.id, { customerId, date: today, bankAccountId: bank.ledger_account_id, amount: "1.00" } as never);
  const fiftieth = cheque(1);
  const fiftyFirst = cheque(2);

  pdcs.clearPdc(business.id, owner.id, fiftieth, today);
  assert.equal(count(), cap, "the 50th receipt comes from a cleared cheque");
  assert.throws(() => pdcs.clearPdc(business.id, owner.id, fiftyFirst, today), /DOCUMENT_LIMIT: This account includes up to 50 receipts\./);
  assert.equal(count(), cap, "nothing half-written");
  const status = sqlite.prepare("SELECT status, receipt_id FROM post_dated_cheques WHERE id = ?").get(fiftyFirst) as { status: string; receipt_id: string | null };
  assert.deepEqual(status, { status: "deposited", receipt_id: null }, "the refused cheque stays deposited");

  // Off the trial, the cheque clears.
  getSystemSqlite().prepare(`UPDATE "user" SET plan_key = 'custom', account_status = 'active', trial_ends_at = NULL WHERE id = ?`).run(owner.id);
  pdcs.clearPdc(business.id, owner.id, fiftyFirst, today);
  assert.equal(count(), cap + 1);
});

// ---------------------------------------------------------------- 3. route error codes

test("3. the import route refuses a read-only account with the plain message, no internal code", async () => {
  const owner = seedUser("import-owner", { owner: true });
  B.createBusiness(basics("Import Owner LLC"), owner.id);
  T.setAccountReadOnly(owner.id, true, superAdmin.id);
  const form = new FormData();
  form.set("backup", new File([Buffer.from("not a backup")], "x.erpbackup"));
  const response = await as(owner.id, () => ImportRoute.POST(new Request(`${origin}/api/businesses/import`, { method: "POST", body: form, headers: { origin } })));
  assert.equal(response.status, 403);
  const body = (await response.json()) as { error: string };
  assert.match(body.error, READ_ONLY_TEXT);
  assert.doesNotMatch(body.error, /ACCOUNT_READ_ONLY/);
  assert.equal(actionErrorMessage(new Error("ACCOUNT_READ_ONLY: This account is read-only."), "x"), "This account is read-only.");
});

// ---------------------------------------------------------------- 4. suspension reaches archived businesses

test("4. suspending a member also covers the account's archived businesses; unarchiving does not let them back in", async () => {
  const owner = seedUser("archive-owner", { owner: true });
  const open = B.createBusiness(basics("Open LLC"), owner.id);
  const shelved = B.createBusiness(basics("Shelved LLC"), owner.id);
  const otherOwner = seedUser("archive-elsewhere", { owner: true });
  const elsewhere = B.createBusiness(basics("Elsewhere Archived LLC"), otherOwner.id);
  const staff = await M.createAndAddBusinessUser(open.id, owner.id, { name: "Staff", email: `arch-${randomUUID().slice(0, 6)}@readonly.test`, password: "password123", modules: ["sales"] });
  await M.createAndAddBusinessUser(shelved.id, owner.id, { name: "Staff", email: staff.email, modules: ["sales"] });
  await M.createAndAddBusinessUser(elsewhere.id, otherOwner.id, { name: "Staff", email: staff.email, modules: ["sales"] });
  // An administrator of Open only (not Shelved).
  const openAdmin = await M.createAndAddBusinessUser(open.id, owner.id, { name: "Open Admin", email: `openadmin-${randomUUID().slice(0, 6)}@readonly.test`, password: "password123", role: "administrator" });
  B.archiveBusiness(shelved.id, owner.id);
  B.archiveBusiness(elsewhere.id, otherOwner.id);

  M.toggleUserSuspension(open.id, owner.id, staff.userId, "suspended");
  assert.equal(membershipOf(shelved.id, staff.userId)!.status, "suspended", "the archived business is in scope");
  assert.equal(membershipOf(elsewhere.id, staff.userId)!.status, "active", "another account's archived business is not");
  B.unarchiveBusiness(shelved.id, owner.id);
  B.unarchiveBusiness(elsewhere.id, otherOwner.id);
  assert.equal(P.getBusinessAccess(shelved.id, staff.userId), null, "unarchived: still locked out");
  assert.ok(P.getBusinessAccess(elsewhere.id, staff.userId));

  // Reactivating reaches the archived business the same way.
  B.archiveBusiness(shelved.id, owner.id);
  M.toggleUserSuspension(open.id, owner.id, staff.userId, "active");
  assert.equal(membershipOf(shelved.id, staff.userId)!.status, "active");

  // An administrator of Open only does not reach Shelved, archived or not.
  M.toggleUserSuspension(open.id, openAdmin.userId, staff.userId, "suspended");
  assert.equal(membershipOf(open.id, staff.userId)!.status, "suspended");
  assert.equal(membershipOf(shelved.id, staff.userId)!.status, "active");
  B.unarchiveBusiness(shelved.id, owner.id);
  M.toggleUserSuspension(open.id, owner.id, staff.userId, "active");
});

// ---------------------------------------------------------------- 6. forbidden page for a module the plan leaves out

/** The text of a rendered element tree (without rendering client components). */
function textOf(node: unknown): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  const element = node as { type?: unknown; props?: { children?: unknown } };
  if (typeof element.type === "function" && element.type === PermissionDenied) {
    return textOf((element.type as (props: unknown) => unknown)(element.props));
  }
  return textOf(element.props?.children);
}

test("6. the forbidden page names the plan when the account's modules leave the module out, the role otherwise", async () => {
  const owner = seedUser("plan-owner", { owner: true });
  const business = B.createBusiness(basics("Plan Modules LLC"), owner.id);
  const staff = await M.createAndAddBusinessUser(business.id, owner.id, { name: "Staff", email: `plan-${randomUUID().slice(0, 6)}@readonly.test`, password: "password123", modules: ["sales"] });
  T.updateTenantModules(owner.id, ["sales", "purchases", "banking", "accounting", "reports"], superAdmin.id);
  assert.equal(P.getBusinessAccess(business.id, owner.id)!.allowedModules.includes("payroll"), false);

  const page = (userId: string, module: string) =>
    as(userId, () => ForbiddenPage({ params: Promise.resolve({ businessId: business.id }), searchParams: Promise.resolve({ module }) }));
  const planText = textOf(await page(owner.id, "payroll"));
  assert.match(planText, /isn't turned on for your account/);
  assert.match(planText, /Payroll isn't turned on for your account\./);
  assert.doesNotMatch(planText, /have the right/);
  assert.match(textOf(await page(owner.id, "einvoicing")), /E-invoicing isn't turned on for your account\./);

  // Allowed by the plan, missing from the person's role: the role message.
  const roleText = textOf(await page(staff.userId, "banking"));
  assert.match(roleText, /Ask an administrator for the right to view Banking & accounts\./);
  // Several modules: the plan message only when the plan leaves out all of them.
  assert.equal(P.isExcludedByPlan("payroll,einvoicing", P.getBusinessAccess(business.id, owner.id)!.allowedModules), true);
  assert.equal(P.isExcludedByPlan("payroll,sales", P.getBusinessAccess(business.id, owner.id)!.allowedModules), false);
  assert.equal(P.isExcludedByPlan(undefined, []), false);
  assert.equal(P.isExcludedByPlan("not-a-module", []), false);
});

// ---------------------------------------------------------------- 7a. archive / delete on a read-only account

test("7a. a read-only account's owner archives, restores and deletes; rename stays refused; suspension still blocks", async () => {
  const owner = seedUser("ro-archive", { owner: true });
  const kept = B.createBusiness(basics("Kept LLC"), owner.id);
  const gone = B.createBusiness(basics("Gone LLC"), owner.id);
  const coAdmin = await M.createAndAddBusinessUser(kept.id, owner.id, { name: "Co Admin", email: `roarch-${randomUUID().slice(0, 6)}@readonly.test`, password: "password123", role: "administrator" });
  T.setAccountReadOnly(owner.id, true, superAdmin.id);

  const run = (fn: () => Promise<{ error?: string }>) => as(owner.id, fn);
  assert.deepEqual(await run(() => BusinessActions.archiveBusinessAction(kept.id)), {});
  assert.deepEqual(await run(() => BusinessActions.unarchiveBusinessAction(kept.id)), {});
  const rename = await run(() => BusinessActions.renameBusinessAction(kept.id, "Renamed LLC"));
  assert.match(String(rename.error), READ_ONLY_TEXT, "rename stays refused");
  assert.deepEqual(await run(() => BusinessActions.deleteBusinessAction(gone.id)), {});
  assert.equal((getSystemSqlite().prepare("SELECT status FROM businesses WHERE id = ?").get(gone.id) as { status: string }).status, "trash");

  // Only the owner: a co-administrator is refused.
  assert.throws(() => B.archiveBusiness(kept.id, coAdmin.userId), /Only the business owner can archive/);
  assert.throws(() => B.deleteBusiness(kept.id, coAdmin.userId), /Only the business owner/);
  // The platform admin can.
  B.archiveBusiness(kept.id, superAdmin.id);
  B.unarchiveBusiness(kept.id, superAdmin.id);

  // A suspended business (or a suspended owner) still refuses.
  T.setBusinessSuspension(kept.id, "suspended", superAdmin.id);
  assert.throws(() => B.archiveBusiness(kept.id, owner.id), /suspended/);
  assert.throws(() => B.deleteBusiness(kept.id, owner.id), /BUSINESS_SUSPENDED/);
  T.setBusinessSuspension(kept.id, "active", superAdmin.id);
  T.toggleTenantSuspension(owner.id, "suspended", superAdmin.id);
  assert.throws(() => B.deleteBusiness(kept.id, owner.id));
  assert.throws(() => B.archiveBusiness(kept.id, owner.id));
  T.toggleTenantSuspension(owner.id, "active", superAdmin.id);
  assert.ok(getSystemSqlite().prepare("SELECT 1 FROM businesses WHERE id = ?").get(kept.id), "still there");
});

// ---------------------------------------------------------------- 7b. e-invoicing jobs on a read-only account

test("7b. a read-only account keeps running e-invoicing jobs only; archived or suspended runs none", async () => {
  assert.deepEqual([...DB.READ_ONLY_ACCOUNT_JOB_KINDS].sort(), [EInvoiceOutbox.JOB_POLL, EInvoiceOutbox.JOB_SUBMIT, EInvoiceOutbox.JOB_VALIDATE].sort());
  const owner = seedUser("ro-jobs", { owner: true });
  const business = B.createBusiness(basics("Read Only Jobs LLC"), owner.id);
  const biz = DB.getBusinessDb(business.id, owner.id).sqlite;
  const seen: string[] = [];
  for (const kind of [EInvoiceOutbox.JOB_VALIDATE, EInvoiceOutbox.JOB_SUBMIT, EInvoiceOutbox.JOB_POLL, "test.ro-other"]) {
    Runner.registerJobHandler(kind, () => { seen.push(kind); });
  }
  const row = (id: string) => (biz.prepare("SELECT status FROM background_jobs WHERE id = ?").get(id) as { status: string }).status;
  const enqueue = (kind: string) => {
    const id = Queue.enqueueJob(biz, { kind, payload: { documentId: randomUUID() } });
    Runner.noteJobEnqueued(business.id);
    return id;
  };
  const tick = () => Runner.runBackgroundTick(Date.now() + 1000);
  const systemRow = () => getSystemDb().select().from(businesses).all().find((b) => b.id === business.id)!;

  T.setAccountReadOnly(owner.id, true, superAdmin.id);
  assert.equal(DB.businessJobMode(systemRow()), "read_only");
  assert.equal(DB.isBusinessRunnable(systemRow()), false);
  const poll = enqueue(EInvoiceOutbox.JOB_POLL);
  const submit = enqueue(EInvoiceOutbox.JOB_SUBMIT);
  const other = enqueue("test.ro-other");
  await tick();
  assert.equal(row(poll), "done", "e-invoice poll runs while read-only");
  assert.equal(row(submit), "done", "e-invoice submit runs while read-only");
  assert.equal(row(other), "pending", "other jobs wait");
  assert.deepEqual(Queue.nextDueAt(biz, DB.READ_ONLY_ACCOUNT_JOB_KINDS), null, "nothing e-invoicing left to do");
  assert.ok(Queue.nextDueAt(biz), "the waiting job is still queued");

  // Archived, or suspended (business or owner): nothing runs, e-invoicing included.
  for (const [label, block, unblock] of [
    ["archived", () => B.archiveBusiness(business.id, owner.id), () => B.unarchiveBusiness(business.id, owner.id)],
    ["business suspended", () => T.setBusinessSuspension(business.id, "suspended", superAdmin.id), () => T.setBusinessSuspension(business.id, "active", superAdmin.id)],
    ["owner suspended", () => T.toggleTenantSuspension(owner.id, "suspended", superAdmin.id), () => T.toggleTenantSuspension(owner.id, "active", superAdmin.id)],
  ] as const) {
    block();
    assert.equal(DB.businessJobMode(systemRow()), "none", label);
    const validate = enqueue(EInvoiceOutbox.JOB_VALIDATE);
    await tick();
    assert.equal(row(validate), "pending", `${label}: e-invoice job waits`);
    unblock();
    Runner.noteJobEnqueued(business.id);
    await tick();
    assert.equal(row(validate), "done", `${label}: runs once allowed (still read-only)`);
  }
  assert.equal(row(other), "pending");

  // Writable again: everything runs.
  T.setAccountReadOnly(owner.id, false, superAdmin.id);
  assert.equal(DB.businessJobMode(systemRow()), "all");
  Runner.noteJobEnqueued(business.id);
  await tick();
  assert.equal(row(other), "done");
  assert.ok(seen.includes("test.ro-other"));
});

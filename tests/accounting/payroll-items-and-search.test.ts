import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-payroll-items-")), BETTER_AUTH_SECRET: "payroll-items-and-search-secret", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb } = await import("../../src/core/db/business");
const { listEmployeesPaginated, saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { listPayslipItems, savePayslipItem, setPayslipItemsActive } = await import("../../src/modules/payroll/services/payslip-item-service");
const { listPayslipAccounts } = await import("../../src/modules/payroll/services/payroll-accounts");

const { admin } = await seedDemoData();
const u = admin.id;
const { id: b } = createBusiness({ name: "Payslip items", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u);
const EXPENSE = "acct-salaries-expense-6100";
const items = () => listPayslipItems(b, u);
const item = (id: string) => items().find((row) => row.id === id)!;
/** Saves an item as it is, with changes. */
const save = (id: string, changes: Partial<Parameters<typeof savePayslipItem>[2]>) => {
  const { name, type, accountId, isVariable } = item(id);
  return savePayslipItem(b, u, { id, name, type, accountId, isVariable, ...changes });
};

test("Changes monthly is the owner's choice for ordinary items, overtime and bonus only", () => {
  for (const { id, kind, isVariable } of items()) {
    if (kind === null || kind === "overtime" || kind === "bonus") {
      save(id, { isVariable: !isVariable });
      assert.equal(item(id).isVariable, !isVariable, id);
      save(id, { isVariable });
    } else {
      assert.throws(() => save(id, { isVariable: !isVariable }), /"Changes monthly" can't be changed/, id);
      save(id, {});
      assert.equal(item(id).isVariable, isVariable, `${id} is saved as it was`);
    }
  }
  savePayslipItem(b, u, { id: "item-unpaid-leave", name: "Unpaid leave", type: "deduction", accountId: EXPENSE });
  assert.equal(item("item-unpaid-leave").isVariable, true, "left out of the input, it stays");
});

test("a name is used once per type, whatever its capitals", () => {
  const add = (name: string, type: "earnings" | "deduction" = "earnings") => savePayslipItem(b, u, { name, type, accountId: EXPENSE });
  assert.throws(() => add(" housing ALLOWANCE "), /^Error: There is already an earning called Housing Allowance\.$/);
  const food = add("Food");
  const fine = add("food", "deduction");
  assert.throws(() => save(food, { name: "transport allowance" }), /already an earning called Transport Allowance/);
  assert.throws(() => save(fine, { type: "earnings" }), /already an earning called Food/);
  save(food, { name: "FOOD" });
  assert.equal(item(food).name, "FOOD", "its own name in other capitals");
  setPayslipItemsActive(b, u, [food], false);
  assert.throws(() => add("Food"), /called FOOD\. It is inactive: activate it instead\./);

  // Two that were there before the rule can still be saved, and renamed apart.
  const twin = add("Twin");
  getBusinessDb(b, u).sqlite.prepare("UPDATE payslip_items SET name = 'Housing Allowance' WHERE id = ?").run(twin);
  save(twin, { accountId: "acct-payroll-deductions-4200" });
  save(twin, { name: "Housing Allowance 2" });
});

test("the accounts suggested for a new item can be chosen", () => {
  const accounts = listPayslipAccounts(getBusinessDb(b, u).sqlite, { forItems: true }).map((account) => account.id);
  for (const id of ["item-basic-salary", "item-other-deduction"]) assert.ok(accounts.includes(item(id).accountId), id);
  assert.equal(item("item-other-deduction").accountId, "acct-payroll-deductions-4200");
});

test("employees are found by document number, IBAN and MOHRE person ID, and documents sort by number", () => {
  const add = (name: string, input: Partial<Parameters<typeof saveEmployee>[2]> = {}) => saveEmployee(b, u, { name, ...input } as Parameters<typeof saveEmployee>[2]);
  add("Zara", {
    iban: "AE07 0331 2345 6789 0123 456", molPersonId: "10000000004321", gratuityEligible: false, annualLeaveDays: 0,
    payItems: [{ itemId: "item-basic-salary", amountMinor: 300_000 }, { itemId: "item-housing-allowance", amountMinor: 150_050 }],
    documents: [{ type: "emirates_id", number: "784-1990-0000000-1", expiryDate: "2027-01-01" }, { type: "other", number: "Second_file", expiryDate: "" }, { type: "other", number: "third", expiryDate: "" }],
  });
  add("Adam", { documents: [{ type: "emirates_id", number: "784-1992-0000000-2", expiryDate: "" }, { type: "passport", number: "n100%", expiryDate: "" }] });
  add("Noor");
  const names = (query: Parameters<typeof listEmployeesPaginated>[2]) => listEmployeesPaginated(b, u, query).rows.map((row) => row.name);
  assert.deepEqual(names({ q: "784-1992" }), ["Adam"]);
  assert.deepEqual(names({ q: "784-19" }), ["Adam", "Zara"]);
  assert.deepEqual(names({ q: "N100%" }), ["Adam"]);
  assert.deepEqual(names({ q: "ae070331" }), ["Zara"]);
  assert.deepEqual(names({ q: "4321" }), ["Zara"]);
  assert.deepEqual(names({ q: "second_file" }), ["Zara"]);
  assert.deepEqual(names({ q: "nothing" }), []);
  assert.equal(listEmployeesPaginated(b, u, { q: "784-1992" }).summary.filteredTotal, 1);

  assert.deepEqual(names({ sort: "document-emirates_id", dir: "desc" }), ["Adam", "Zara", "Noor"]);
  assert.deepEqual(names({ sort: "document-emirates_id", dir: "asc" }), ["Noor", "Zara", "Adam"]);
  assert.equal(names({ sort: "document-other", dir: "desc" })[0], "Zara");
  assert.equal(names({ sort: "allowances", dir: "desc" })[0], "Zara");
  assert.equal(names({ sort: "annualLeaveDays", dir: "asc" })[0], "Zara");
  assert.equal(names({ sort: "gratuityEligible", dir: "asc" })[0], "Zara");

  const zara = listEmployeesPaginated(b, u, { q: "zara" }).rows[0];
  assert.deepEqual([zara.gratuityEligible, zara.annualLeaveDays, zara.monthlySalaryMinor - zara.basicSalaryMinor], [false, 0, 150_050]);
  assert.deepEqual(zara.documents.map((row) => row.number), ["784-1990-0000000-1", "Second_file", "third"], "in the order they were entered");
  assert.equal(listEmployeesPaginated(b, u, { q: "adam" }).rows[0].gratuityEligible, true);
});

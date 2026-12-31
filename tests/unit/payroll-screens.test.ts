import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { primaryNav } from "../../src/components/app-shell/nav-items";
import { scoreCommandItem } from "../../src/components/command-palette";
import { PermissionsProvider } from "../../src/components/permissions-provider";
import type { ModuleCapabilities } from "../../src/core/permissions/module-access";
import { CustomerTable } from "../../src/modules/customers/customer-table";
import { EmployeeTable, employeeColumns } from "../../src/modules/payroll/components/employee-table";
import { amountOf, daysOf, pastedAmounts, readAmount } from "../../src/modules/payroll/components/money-text";
import type { EmployeeListRow } from "../../src/modules/payroll/services/employee-service";

test("amounts are read as people type them", () => {
  for (const [text, minor] of [
    ["1,500", 150_000], ["1 500.50", 150_050], ["1\u00a0500.50", 150_050], [" 1,234,567.89 ", 123_456_789], ["1500", 150_000], ["999", 99_900], ["0", 0], ["0.05", 5], ["", 0], ["  ", 0],
  ] as const) {
    assert.equal(readAmount(text, 2, "Basic Salary"), minor, text);
    assert.equal(amountOf(text, 2), minor, text);
  }
  assert.equal(readAmount("1,500.125", 3, "Amount"), 1_500_125, "three decimals in KWD");
  assert.equal(readAmount("1,500", 0, "Amount"), 1_500);
});

test("anything else is refused in plain words, and counts as 0 while typing", () => {
  for (const text of ["1,50", "1,5000", "15,00.00", "0,500", "1500,000", "1,500,00", "1.500,00", "-", "-5", "1500.", "abc", "1e5"]) {
    assert.throws(() => readAmount(text, 2, "Basic Salary"), { message: "Basic Salary: enter an amount like 1500.50" }, text);
    assert.equal(amountOf(text, 2), 0, text);
  }
  assert.throws(() => readAmount("x", 0, "Amount"), { message: "Amount: enter an amount like 1500" });
  assert.throws(() => readAmount("9999999999999", 2, "Overtime"), { message: "Overtime: this amount is too large" });
  assert.throws(() => readAmount("9,999,999,999,999", 2, "Overtime"), { message: "Overtime: this amount is too large" });
  assert.equal(readAmount("999999999999", 2, "Overtime"), 99_999_999_999_900);
  assert.throws(() => readAmount("1.255", 2, "Amount"), /no more than 2 decimal places/);
});

test("a pasted column: a dash is empty, a comma that is no thousands mark stays", () => {
  assert.deepEqual(pastedAmounts("1,500.00\r\n -   \r\n\r\n1,50\tnext column\n–\r\n"), ["1500.00", "", "", "1,50", ""]);
  assert.deepEqual(pastedAmounts("12"), ["12"]);
  assert.equal(daysOf(pastedAmounts("1,5\n2")[0]), 0, "never 15 days");
});

test("Ctrl+K finds the payroll pages by the words people use", () => {
  const items = primaryNav.flatMap((group) => group.items.map((item) => ({
    label: item.label, hint: group.label, keywords: [group.label, item.label, item.path, item.keywords].filter(Boolean).join(" "), onSelect: () => {},
  })));
  const found = (query: string) => items.filter((item) => scoreCommandItem(item, query) > 0).map((item) => item.label);
  for (const [label, words] of Object.entries({
    Payslips: ["pay run", "overtime", "bonus", "salary slip"],
    "End of service": ["gratuity", "final settlement", "EOSB"],
    Employees: ["staff", "leave", "raise", "increment"],
    Advances: ["loan"],
    "Salary payments": ["WPS", "SIF"],
  })) for (const word of words) assert.deepEqual(found(word), [label], word);
  assert.ok(found("payroll").includes("Payslips"));
  assert.deepEqual(found("form 201"), ["UAE VAT return"], "the words that were in the shell still work");
  assert.ok(found("writeoff").includes("Stock adjustments") && found("unrealized").includes("FX revaluation"));
});

const row: EmployeeListRow = {
  id: "e1", name: "Ali", email: null, code: "EMP-1", designation: null, department: null, nationality: null, dateOfBirth: null, phone: null, address: null, payMethod: "wps",
  iban: null, bankRoutingCode: null, molPersonId: null, joiningDate: null, leavingDate: null, notes: null, isActive: true, gratuityEligible: false, annualLeaveDays: 30,
  documents: [
    { type: "emirates_id", number: "784-1990-0000000-1", expiryDate: "2026-12-01" }, { type: "other", number: "A-1", expiryDate: null }, { type: "other", number: "B-2", expiryDate: "2027-05-05" },
  ],
  nextExpiry: "2026-12-01", status: "active", basicSalaryMinor: 300_000, monthlySalaryMinor: 450_050, salaryDueMinor: 0, advanceBalanceMinor: 0, gratuityMinor: null, leaveLeftMicros: null,
} as EmployeeListRow;

test("every employee field is a column, one value per CSV column", () => {
  const columns = employeeColumns({ currency: "AED", today: "2026-12-28", expiringBefore: "2027-02-26" });
  const csv = Object.fromEntries(columns.flatMap((column) => (typeof column.csv === "function" ? [[column.label, column.csv(row)]] : column.csv.map((part) => [part.header, part.accessorFn!(row)]))));
  assert.equal(csv["Emirates ID"], "784-1990-0000000-1");
  assert.equal(csv["Emirates ID expiry"], "2026-12-01");
  assert.equal(csv["Other document"], "A-1; B-2");
  assert.equal(csv["Other document expiry"], "2027-05-05");
  assert.equal(csv.Passport, "");
  assert.deepEqual([csv.Allowances, csv["Annual leave days a year"], csv["Gets gratuity"]], ["1500.50", "30", "No"]);
  assert.equal(new Set(columns.map((column) => column.id)).size, columns.length);
});

function render(node: ReactNode, path: string, capabilities: Record<string, string[]>) {
  const provider: Parameters<typeof PermissionsProvider>[0] = { capabilities: capabilities as unknown as ModuleCapabilities, isAdministrator: false, children: node };
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: { push() {}, refresh() {}, replace() {}, prefetch() {}, back() {}, forward() {} } as never },
    createElement(PathnameContext.Provider, { value: path }, createElement(NuqsTestingAdapter, null, createElement(PermissionsProvider, provider)))));
}
const summary = { unfilteredTotal: 1, filteredTotal: 1, activeCount: 1 };

test("the employee list shows a row menu and tick boxes only to who can use them", () => {
  const list = createElement(EmployeeTable, {
    businessId: "b", currency: "AED", minorUnit: 2, today: "2026-12-28", nextPeriod: "2027-01", expiringBefore: "2027-02-26", employees: [row], departments: [],
    summary: { ...summary, monthlySalaryMinor: 0, salaryDueMinor: 0, advanceBalanceMinor: 0 },
  });
  const shown = (actions: string[]) => {
    const html = render(list, "/b/b/payroll/employees", { payroll: actions });
    assert.match(html, /Ali/);
    return [/Actions for Ali/.test(html), /Select Ali/.test(html)];
  };
  assert.deepEqual(shown(["view"]), [false, false]);
  assert.deepEqual(shown(["view", "export"]), [false, true], "ticked rows can be exported");
  assert.deepEqual(shown(["view", "create"]), [true, false], "Give advance");
  assert.deepEqual(shown(["view", "edit"]), [true, true]);
  assert.deepEqual(shown(["view", "delete"]), [true, true]);
});

test("customers keep their row menu, for the statement", () => {
  const list = createElement(CustomerTable, { businessId: "b", currency: "AED", customers: [{ id: "c1", name: "Gulf", email: null, phone: null, isActive: true, balanceMinor: 0 }], summary: { ...(summary as object), totalOwedMinor: 0 } as never });
  const shown = (actions: string[]) => {
    const html = render(list, "/b/b/customers", { sales: actions });
    return [/Actions for Gulf/.test(html), /Select Gulf/.test(html)];
  };
  assert.deepEqual(shown(["view"]), [true, false]);
  assert.deepEqual(shown(["view", "edit"]), [true, true]);
});

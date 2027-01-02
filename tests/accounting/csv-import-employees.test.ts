import assert from "node:assert/strict";
import test from "node:test";
import { AsyncLocalStorage } from "node:async_hooks";

// CSV import of employees: each row goes through saveEmployee, with its
// department, monthly pay and documents.

(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external.js");
const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external.js");
const { auth } = await import("../../src/core/auth/auth");
const { getTrustedOrigins } = await import("../../src/core/config/app-url");
const ImportRoute = await import("../../src/app/api/businesses/[businessId]/csv-import/[type]/route");
const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const M = await import("../../src/core/permissions/membership-service");
const { addDaysIso } = await import("../../src/core/dates");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { leaveBalances } = await import("../../src/modules/payroll/services/leave-service");
const { importCsv, inspectImportFile } = await import("../../src/modules/csv-import/csv-import-service");
const { IMPORT_DEFINITIONS, matchHeadings } = await import("../../src/modules/csv-import/import-definitions");
const { createDepartment, setDepartmentsActive } = await import("../../src/modules/payroll/services/department-service");
const { listEmployeeDocuments, readEmployees, saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { listEmployeeSalaries } = await import("../../src/modules/payroll/services/salary-service");
const { deletePayslipItem } = await import("../../src/modules/payroll/services/payslip-item-service");

const seeded = await seedDemoData();
const owner = seeded.admin.id;
const newBusiness = (name: string, currency = "AED") => createBusiness({ name, country: "United Arab Emirates", currency, financialYearStartMonth: 1 }, owner).id;
const dbOf = (business: string) => getBusinessDb(business, owner).sqlite;
const count = (business: string, table: string) => dbOf(business).prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get() as number;
const nextNumber = (business: string) => dbOf(business).prepare("SELECT employee_next_number FROM business_accounting_settings").pluck().get() as number;
const bytes = (text: string) => new TextEncoder().encode(text);

/** Imports `text`, its columns matched by their headings. */
function run(business: string, text: string | string[], { commit = true, user = owner } = {}) {
  const file = bytes(Array.isArray(text) ? text.join("\n") : text);
  const { mapping } = inspectImportFile(business, user, "employees", file);
  return importCsv(business, user, "employees", file, { mapping, fileName: "staff.csv", commit });
}
const notes = (result: ReturnType<typeof run>) => result.rows.map((row) => [row.row, row.result, ...row.notes]);
const byName = (business: string) => new Map(readEmployees(dbOf(business)).map((employee) => [employee.name, employee]));

const FULL = [
  "Employee Name,Staff No,Job Title,Dept,Nationality,Date of joining,Mobile,E-mail,Basic,Housing,Transport,Other Allowances,Payment method,IBAN No,Routing code,MOL ID,EID,EID expiry,Passport No.,Passport expiry,Visa,Visa expiry,Remarks,Status",
  'Ali Khan,E-7,Technician,site TEAM,Pakistan,15/01/2024,\'+971 50 111 2222,ali@x.ae,"AED 3,000.50",1000,0,250,,ae07 0331 2345 6789 0123 456,203320101,10000000000001,784-1990-1234567-1,2027-05-01,AB123,31/12/2030,,,"Night shift\nSpeaks Urdu",Active',
  "محمد أحمد,,مهندس,الهندسة,,,,,5000,,,,cash,,,,,,,,201/2026/77,01/02/2028,,inactive",
  "Sara Lee,,,الهندسة,,,,,,,,,Bank Transfer,,,,,,,,,,,",
  "Omar Said,,,,,,,,,,,,,,,,,,,,,,,",
];

test("columns match their usual headings and the template's own", () => {
  const headings = FULL[0].split(",");
  const fields = IMPORT_DEFINITIONS.employees.fields;
  // FULL is a file made before the columns of a business that moves over were added.
  const added = ["leavingDate", "annualLeaveLeft", "annualLeaveOn", "gratuityEligible"];
  assert.deepEqual(matchHeadings("employees", headings), Object.fromEntries(fields.filter(({ key }) => !added.includes(key)).map(({ key }, index) => [key, index])));
  assert.deepEqual(matchHeadings("employees", ["Name", "Last working day", "Leave balance", "Gratuity eligible"]), { name: 0, leavingDate: 1, annualLeaveLeft: 2, gratuityEligible: 3 });
  assert.deepEqual(matchHeadings("employees", fields.map(({ label }) => label)), Object.fromEntries(fields.map(({ key }, index) => [key, index])));
  assert.deepEqual(matchHeadings("employees", ["Code", "Name", "Position", "Labour card number", "Account number"]), { code: 0, name: 1, designation: 2, molPersonId: 3, iban: 4 });
  // What everyone earns in all is not the basic salary.
  assert.deepEqual(matchHeadings("employees", ["Name", "Monthly salary"]), { name: 0 });
});

test("a preview leaves nothing behind; the import saves pay, documents and departments", () => {
  const b = newBusiness("Staff LLC");
  const site = createDepartment(b, owner, "Site team");
  const before = () => [count(b, "employees"), count(b, "departments"), count(b, "employee_salaries"), count(b, "employee_salary_items"), count(b, "employee_documents"), count(b, "activity_logs"), nextNumber(b)];
  const start = before();
  const preview = run(b, FULL, { commit: false });
  assert.deepEqual([preview.added, preview.skipped, preview.problems, preview.imported], [4, 0, 0, false], JSON.stringify(notes(preview)));
  assert.deepEqual(before(), start);

  assert.equal(run(b, FULL).imported, true);
  const staff = byName(b);
  const ali = staff.get("Ali Khan")!;
  assert.deepEqual(
    [ali.code, ali.designation, ali.departmentId, ali.nationality, ali.joiningDate, ali.phone, ali.email, ali.payMethod, ali.iban, ali.bankRoutingCode, ali.molPersonId, ali.notes, ali.isActive],
    ["E-7", "Technician", site, "Pakistan", "2024-01-15", "+971 50 111 2222", "ali@x.ae", "wps", "AE070331234567890123456", "203320101", "10000000000001", "Night shift\nSpeaks Urdu", true],
  );
  assert.deepEqual(ali.payItems.map(({ itemId, amountMinor }) => [itemId, amountMinor]), [["item-basic-salary", 300_050], ["item-housing-allowance", 100_000], ["item-other-allowance", 25_000]]);
  assert.deepEqual(listEmployeeSalaries(b, owner, ali.id).map((salary) => [salary.fromPeriod, salary.monthlyMinor]), [["2024-01", 425_050]], "paid from the month he joined");
  assert.deepEqual(listEmployeeDocuments(b, owner, ali.id).map(({ type, number, expiryDate }) => [type, number, expiryDate]), [["emirates_id", "784-1990-1234567-1", "2027-05-01"], ["passport", "AB123", "2030-12-31"]]);

  const arabic = staff.get("محمد أحمد")!;
  assert.deepEqual([arabic.designation, arabic.departmentName, arabic.payMethod, arabic.isActive, arabic.basicSalaryMinor], ["مهندس", "الهندسة", "cash", false, 500_000]);
  assert.deepEqual(listEmployeeDocuments(b, owner, arabic.id).map(({ type, number, expiryDate }) => [type, number, expiryDate]), [["visa", "201/2026/77", "2028-02-01"]]);
  assert.deepEqual([staff.get("Sara Lee")!.payMethod, staff.get("Sara Lee")!.departmentId], ["bank", arabic.departmentId]);
  assert.deepEqual([staff.get("Omar Said")!.payMethod, staff.get("Omar Said")!.departmentId], ["cash", null], "no IBAN or MOHRE ID: cash");
  assert.equal(count(b, "departments"), 2, "one new department for two employees");
  const codes = ["محمد أحمد", "Sara Lee", "Omar Said"].map((name) => staff.get(name)!.code);
  assert.equal(new Set(codes).size, 3);
  assert.ok(codes.every(Boolean));
  assert.deepEqual(dbOf(b).prepare("SELECT action, entity_type AS type, summary FROM activity_logs ORDER BY rowid DESC LIMIT 1").get(), { action: "imported", type: "employee", summary: "Imported 4 employees from staff.csv" });

  // The same file again adds nothing.
  const again = run(b, FULL);
  assert.deepEqual([again.added, again.skipped, again.imported], [0, 4, false]);
});

test("IDs in use are skipped and never updated, and so are names without an ID of their own", () => {
  const b = newBusiness("Duplicates LLC");
  saveEmployee(b, owner, { name: "Ali Khan", code: "E-7", designation: "Driver" });
  const result = run(b, ["ID,Name,Designation", "e-7,Someone Else,Cook", ",ALI  khan,Cook", "E-8,New One,Cook", "E-8,Other One,Cook", ",new one,Cook", "E-9,Ali Khan,Cook"]);
  assert.deepEqual(notes(result), [
    [2, "skip", "Employee ID is already in your employees"], [3, "skip", "Employee name is already in your employees"], [4, "add"],
    [5, "skip", "Same employee ID as row 4"], [6, "skip", "Same employee name as row 4"], [7, "add"],
  ]);
  assert.deepEqual(readEmployees(dbOf(b)).map(({ name, code, designation }) => [code, name, designation].join()).sort(), ["E-7,Ali Khan,Driver", "E-8,New One,Cook", "E-9,Ali Khan,Cook"]);
});

test("an empty ID gets a number that no other row of the file has", () => {
  const b = newBusiness("Numbers LLC");
  saveEmployee(b, owner, { name: "First" });
  const [first] = readEmployees(dbOf(b));
  const nth = (add: number) => first.code!.replace(/\d+$/, (digits) => String(Number(digits) + add).padStart(digits.length, "0"));
  const result = run(b, ["Employee ID,Name", ",Second", `${nth(1)},Third`, `${nth(2).toLowerCase()},Fourth`, ",Fifth"]);
  assert.equal(result.imported, true, JSON.stringify(notes(result)));
  const staff = byName(b);
  assert.deepEqual(["Second", "Third", "Fourth", "Fifth"].map((name) => staff.get(name)!.code), [nth(3), nth(1), nth(2).toLowerCase(), nth(4)]);
});

test("every problem names its cell, and one bad row keeps all out with its new department", () => {
  const b = newBusiness("Problems LLC");
  setDepartmentsActive(b, owner, [createDepartment(b, owner, "Old shop")], false);
  const start = [count(b, "employees"), count(b, "departments"), nextNumber(b)];
  const result = run(b, [
    "Name,Department,Joining date,Email,Basic salary,Housing allowance,Paid by,IBAN,MOHRE person ID,Emirates ID,Emirates ID expiry,Passport,Status",
    "Good One,Brand new,,,,,,,,,,,",
    "Bad One,Brand new,31/02/2024,not-an-email,abc,10.555,cheque,1.23457E+15,1.00235E+13,7.84199E+14,soon,,maybe",
    `,old SHOP,,,-500,,,,,,,${"P".repeat(81)},`,
    `Long One,${"D".repeat(81)},,,"1.234,50",9999999999999,,${"1".repeat(41)},,,,,`,
    "Good Two,brand NEW,,,,,,,,,,,",
  ]);
  assert.deepEqual([result.added, result.problems, result.imported], [2, 3, false]);
  assert.deepEqual([count(b, "employees"), count(b, "departments"), nextNumber(b)], start);
  const shortened = "Excel shortened this number and lost its digits. Format the column as Text in Excel, correct the number and save the CSV again";
  assert.deepEqual([...result.rows[1].notes].sort(), [
    "Basic salary “abc”: Enter an amount in AED, such as 1234.50",
    "Email “not-an-email”: Enter a valid email address",
    "Emirates ID expiry “soon”: Enter a date as DD/MM/YYYY or YYYY-MM-DD",
    `Emirates ID “7.84199E+14”: ${shortened}`,
    "Housing allowance “10.555”: The amount must have no more than 2 decimal places",
    `IBAN “1.23457E+15”: ${shortened}`,
    "Joining date “31/02/2024”: Enter a date as DD/MM/YYYY or YYYY-MM-DD",
    `MOHRE person ID “1.00235E+13”: ${shortened}`,
    "Paid by “cheque”: Use WPS, Bank transfer or Cash",
    "Status “maybe”: Use Active or Inactive",
  ].sort());
  const plain = (row: number) => result.rows[row].notes.map((note) => note.replace(/(.)\1{30,}…?/u, "…"));
  assert.deepEqual(plain(2), [
    "Department “old SHOP”: This department is inactive. Activate it, or correct the name in the file", "Basic salary “-500”: Enter 0 or more",
    "Employee name: Enter the employee's name", "Passport “…”: Use at most 80 characters",
  ]);
  assert.deepEqual(plain(3), [
    "Department “…”: Use at most 80 characters", "Basic salary “1.234,50”: Enter an amount in AED, such as 1234.50", "Housing allowance “9999999999999”: This amount is too large", "IBAN “…”: Use at most 40 characters",
  ]);
});

test("a department that failed with its row is made again by the next row", () => {
  const b = newBusiness("Departments LLC");
  const result = run(b, ["Name,Department,Email", "Bad,Workshop,nope", "Good,workshop,"]);
  assert.deepEqual(notes(result), [[2, "problem", "Email “nope”: Enter a valid email address"], [3, "add"]]);
  assert.equal(run(b, ["Name,Department", "Good,Work  Shop", "Better,WORK SHOP"]).imported, true);
  assert.deepEqual(dbOf(b).prepare("SELECT name FROM departments").pluck().all(), ["Work Shop"]);
});

test("another currency's decimals, and an allowance the business deleted", () => {
  const b = newBusiness("Dinar Staff LLC", "KWD");
  deletePayslipItem(b, owner, "item-housing-allowance");
  assert.equal(run(b, ["Name,Basic,Housing", "Ali,\"KWD 1,000.125\",0"]).imported, true);
  assert.equal(byName(b).get("Ali")!.basicSalaryMinor, 1_000_125);
  assert.deepEqual(run(b, ["Name,Housing", "Sara,5"]).rows[0].notes, ["Housing allowance “5”: This payslip item is inactive or deleted. Leave the column out"]);
});

test("a business that moves over brings the leave left, who left, and who gets gratuity", () => {
  const b = newBusiness("Moving LLC");
  const today = getBusinessTodayIso();
  const [gone, soon] = [addDaysIso(today, -20), addDaysIso(today, 30)];
  const result = run(b, [
    "Name,Joining date,Leaving date,Annual leave left,Gets gratuity,Basic",
    "Known,2020-01-01,,12.5,Yes,3000", "Below zero,2020-01-01,,-2 days,,3000", `Left,2020-01-01,${gone},7,no,3000`, `Starts soon,${soon},,0,,3000`, "Unknown,2020-01-01,,,,3000",
  ]);
  assert.equal(result.imported, true, JSON.stringify(notes(result)));
  const staff = byName(b);
  const left = (name: string) => leaveBalances(dbOf(b), [staff.get(name)!]).get(staff.get(name)!.id)?.leftMicros;
  assert.deepEqual(["Known", "Below zero", "Left", "Unknown"].map((name) => (left(name) === undefined ? null : Math.round(left(name)! / 1_000_000 * 2) / 2)), [12.5, -2, 7, null]);
  assert.deepEqual([staff.get("Left")!.leavingDate, staff.get("Left")!.gratuityEligible, staff.get("Known")!.gratuityEligible, staff.get("Unknown")!.gratuityEligible], [gone, false, true, true]);
  // From today on it is worked out: a month later there is more.
  const later = leaveBalances(dbOf(b), [staff.get("Known")!], addDaysIso(today, 60)).get(staff.get("Known")!.id)!.leftMicros;
  assert.ok(later > 17_000_000 && later < 18_000_000, String(later));

  const wrong = run(newBusiness("Moving wrong LLC"), ["Name,Joining date,Leaving date,Annual leave left,Gets gratuity", "One,2024-05-01,2024-04-01,many,perhaps", "Two,,,500,"]);
  assert.deepEqual(wrong.rows.map((row) => [...row.notes].sort()), [
    ["Annual leave left “many”: Enter a number of days, such as 12.5", "Gets gratuity “perhaps”: Use Yes or No", "Leaving date “2024-04-01”: The leaving date is before the joining date"],
    ["Annual leave left “500”: Enter fewer days"],
  ]);
});

test("the balance can be of another day, and UAE and GCC nationals start without gratuity", () => {
  const b = newBusiness("Another day LLC");
  const result = run(b, [
    "Name,Nationality,Joining date,Annual leave left,Annual leave left on,Gets gratuity",
    "Later,India,2020-01-01,30,2099-01-01,", "Emirati,UAE,2020-01-01,,,", "Omani,Oman,2020-01-01,,,Yes", "Old text,Saudi,,,2026-01-01,",
  ]);
  assert.equal(result.imported, true, JSON.stringify(notes(result)));
  const staff = byName(b);
  assert.deepEqual(["Later", "Emirati", "Omani", "Old text"].map((name) => staff.get(name)!.gratuityEligible), [true, false, true, false]);
  const balance = leaveBalances(dbOf(b), [staff.get("Later")!]).get(staff.get("Later")!.id)!;
  assert.deepEqual([balance.since, balance.leftMicros], ["2099-01-01", 30_000_000]);
  assert.deepEqual(run(b, ["Name,Joining date,Annual leave left,Annual leave left on", "Early,2024-05-01,5,2024-04-01"]).rows[0].result, "problem");
});

test("columns that mean something else are left alone, and the file goes in as it did before", () => {
  const b = newBusiness("Old file LLC");
  const headings = ["Employee ID", "Name", "Start date", "End date", "Resignation date", "Basic", "Gratuity", "End of service gratuity"];
  assert.deepEqual(matchHeadings("employees", headings), { code: 0, name: 1, joiningDate: 2, basicSalary: 5 });
  const result = run(b, [headings.join(), "E-1,Ali,2024-01-15,2027-01-14,2026-12-01,3000,14500.00,14500.00"]);
  assert.equal(result.imported, true, JSON.stringify(notes(result)));
  const ali = byName(b).get("Ali")!;
  assert.deepEqual([ali.leavingDate, ali.gratuityEligible, ali.basicSalaryMinor], [null, true, 300_000]);
});

test("2,000 employees go in at once", () => {
  const b = newBusiness("Large Staff LLC");
  const started = performance.now();
  assert.equal(run(b, ["Name,Department,Basic", ...Array.from({ length: 2000 }, (_, index) => `Worker ${index},Team ${index % 20},1000`)]).imported, true);
  const seconds = (performance.now() - started) / 1000;
  assert.ok(seconds < 30, `took ${seconds.toFixed(1)} s`);
  assert.deepEqual([count(b, "employees"), count(b, "departments")], [2000, 20]);
});

test("it needs the right to add employees, in the service and in the route", async () => {
  const b = newBusiness("Rights LLC");
  const member = async (name: string, capabilities: Record<string, string[]>) => (await M.createAndAddBusinessUser(b, owner, { name, email: `${name}@staff.test`, password: "password123", capabilities: capabilities as never })).userId;
  const viewer = await member("viewer", { payroll: ["view"], sales: ["view", "create"] });
  const clerk = await member("clerk", { payroll: ["view", "create"] });
  const text = "Name,Department\nP Employee,New dept";
  assert.throws(() => inspectImportFile(b, viewer, "employees", bytes(text)), /PERMISSION_DENIED/);
  assert.throws(() => importCsv(b, viewer, "employees", bytes(text), { mapping: { name: 0 }, commit: true }), /PERMISSION_DENIED/);

  let signedIn = viewer;
  (auth.api as unknown as { getSession: () => Promise<unknown> }).getSession = async () => ({ user: { id: signedIn, status: "active" }, session: { id: "s", userId: signedIn } });
  const origin = getTrustedOrigins()[0] ?? "http://localhost:3000";
  const post = async (user: string) => {
    signedIn = user;
    const body = new FormData();
    body.set("file", new File([text], "staff.csv"));
    body.set("mapping", JSON.stringify({ name: 0, department: 1 }));
    body.set("commit", "1");
    const request = new Request(`${origin}/api`, { method: "POST", body, headers: { origin } });
    const workStore = { route: "/test", incrementalCache: {}, forceStatic: false, dynamicShouldError: false };
    const requestStore = { type: "request", phase: "action", headers: new Headers({ origin }) };
    return (await workAsyncStorage.run(workStore as never, () => workUnitAsyncStorage.run(requestStore as never, () => ImportRoute.POST(request, { params: Promise.resolve({ businessId: b, type: "employees" }) }))))!;
  };
  assert.equal((await post(viewer)).status, 403);
  assert.equal(count(b, "employees") + count(b, "departments"), 0);
  const added = await post(clerk);
  assert.deepEqual([added.status, (await added.json()).imported], [200, true]);
  assert.equal(count(b, "employees"), 1);
});

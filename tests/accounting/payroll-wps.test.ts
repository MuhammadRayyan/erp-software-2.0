import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-payroll-wps-")),
  BETTER_AUTH_SECRET: "payroll-wps-file-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { getBusinessProfile, updateBusinessProfile } = await import("../../src/modules/business-profile/business-profile-service");
const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { savePayslip } = await import("../../src/modules/payroll/services/payslip-service");
const { saveAdvance } = await import("../../src/modules/payroll/services/advance-service");
const { saveSalaryPayment, voidSalaryPayment } = await import("../../src/modules/payroll/services/salary-payment-service");
const { generateWpsSifFile, logWpsFile, saveWpsCompany } = await import("../../src/modules/payroll/services/wps-service");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const bank = (sqlite.prepare("SELECT id FROM bank_accounts WHERE is_active = 1 AND currency_code = 'AED' AND is_cash_account = 0 LIMIT 1").get() as { id: string }).id;

/** A valid UAE IBAN for an account number (check digits worked out). */
function iban(account: string) {
  const bban = `033${account.padStart(16, "0")}`;
  const check = 98n - (BigInt(`${bban}101400`) % 97n);
  return `AE${String(check).padStart(2, "0")}${bban}`;
}
const details = (index: number) => ({ molPersonId: `1000000000000${index}`, bankRoutingCode: "203320101", iban: iban(String(index)), payMethod: "wps" as const });
const line = (itemId: string, amountMinor: number, extra: object = {}) => {
  const deduction = ["item-advance-deduction", "item-unpaid-leave", "item-other-deduction"].includes(itemId);
  return { itemId, type: deduction ? "deduction" as const : "earnings" as const, description: itemId, accountId: "acct-salaries-expense-6100", amountMinor, ...extra };
};
const slip = (employeeId: string, period: string, lines: ReturnType<typeof line>[], date = `${period}-28`) => savePayslip(businessId, userId, { employeeId, period, date, lines, autoPost: true });
const pay = (lines: { payslipId: string; amountMinor: number }[], extra: object = {}) => saveSalaryPayment(businessId, userId, { date: "2032-02-01", bankAccountId: bank, lines, ...extra }, "post")[0];
const file = (paymentId: string, options: object = {}) => generateWpsSifFile(businessId, userId, { paymentId, ...options });
const records = (content: string) => content.trimEnd().split("\r\n").map((record) => record.split(","));

const company = { legalName: "Emberline Technical LLC", tradingName: "Emberline", country: "United Arab Emirates", countryCode: "AE" };
const ali = saveEmployee(businessId, userId, { name: "Ali Khan", ...details(1) });
const sara = saveEmployee(businessId, userId, { name: "Sara Ahmed", ...details(2) });

test("the company's two numbers are typed where the file is made, by whoever may post payroll", async () => {
  const b = createBusiness({ name: "Fresh WPS LLC", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 4 }, userId).id;
  const member = async (name: string, actions: string[]) => (await createAndAddBusinessUser(b, userId, { name, email: `${name}@wps.test`, password: "password123", capabilities: { payroll: actions } as never })).userId;
  const [poster, viewer] = [await member("poster", ["view", "create", "edit", "post", "export"]), await member("viewer", ["view", "create", "export"])];
  const before = getBusinessProfile(b, userId);
  assert.throws(() => saveWpsCompany(b, viewer, { establishmentId: "123456" }), /PERMISSION_DENIED/);
  assert.throws(() => saveWpsCompany(b, poster, {}), /Enter the number/);
  assert.throws(() => saveWpsCompany(b, poster, { establishmentId: "12-34567890123456" }), /up to 13 digits/);
  assert.throws(() => saveWpsCompany(b, poster, { establishmentId: "123456", routingCode: "12345" }), /9-digit routing code/);
  const read = () => { const { molEstablishmentId, wpsBankRoutingCode } = getBusinessProfile(b, userId); return [molEstablishmentId, wpsBankRoutingCode]; };
  assert.deepEqual(read(), ["", ""], "none of it when one is wrong");
  saveWpsCompany(b, poster, { establishmentId: "123 456" });
  assert.deepEqual(read(), ["123456", ""]);
  saveWpsCompany(b, poster, { routingCode: "203320101" });
  assert.deepEqual(read(), ["123456", "203320101"]);
  // Right already: an administrator's to change.
  assert.throws(() => saveWpsCompany(b, poster, { routingCode: "203320102" }), /administrator/);
  saveWpsCompany(b, poster, { routingCode: "203320101" });
  // Nothing else of the profile moved.
  const after = getBusinessProfile(b, userId);
  assert.deepEqual({ ...after, molEstablishmentId: "", wpsBankRoutingCode: "", createdAt: "", updatedAt: "" }, { ...before, createdAt: "", updatedAt: "" });
  assert.equal(getBusinessDb(b, userId).sqlite.prepare("SELECT COUNT(*) FROM activity_logs WHERE summary = 'Entered the company''s numbers for the WPS file'").pluck().get(), 3);
});

test("the company's own numbers are asked for first", () => {
  const id = pay([{ payslipId: slip(ali, "2032-01", [line("item-basic-salary", 100_000)]), amountMinor: 100_000 }]);
  const before = file(id);
  assert.equal(before.valid, false);
  assert.deepEqual(before.errors.map((issue) => /establishment ID|routing code/.test(issue.message)), [true, true]);
  assert.deepEqual(before.errors.map((issue) => issue.company), ["establishmentId", "routingCode"]);
  updateBusinessProfile(businessId, userId, { ...company, molEstablishmentId: "123456", wpsBankRoutingCode: "203320101" } as never);
  assert.deepEqual(file(id).errors, []);
  voidSalaryPayment(businessId, userId, id);
  assert.throws(() => file(id), /cancel/);
  assert.throws(() => file("nope"), /not found/);
});

test("fixed and variable pay, unpaid days and the total, record by record", () => {
  const payslip = slip(ali, "2032-02", [
    line("item-basic-salary", 200_000), line("item-housing-allowance", 80_000), line("item-overtime-pay", 15_000), line("item-bonus-commission", 5_000), line("item-leave-salary", 7_000),
    line("item-unpaid-leave", 20_000, { quantityMicros: 2_000_000 }),
  ], "2032-03-01");
  const id = pay([{ payslipId: payslip, amountMinor: 287_000 }], { reference: "FEB, 2032" });
  const sif = file(id);
  assert.deepEqual(sif.errors, []);
  assert.equal(sif.period, "2032-02", "the salary month, though the payslip is dated in March");
  const [edr, evp, scr, ...rest] = records(sif.content);
  assert.equal(rest.length, 0);
  assert.deepEqual(edr, ["EDR", "10000000000001", "203320101", iban("1"), "2032-02-01", "2032-02-29", "29", "2600.00", "270.00", "2"]);
  assert.deepEqual(evp, ["EVP", "10000000000001", "203320101", "0.00", "0.00", "0.00", "0.00", "150.00", "50.00", "70.00"]);
  assert.deepEqual([scr[0], scr[1], scr[2], scr[5], scr[6], scr[7], scr[8], scr[9]], ["SCR", "0000000123456", "203320101", "022032", "1", "2870.00", "AED", "FEB 2032"]);
  assert.match(scr[3], /^\d{4}-\d\d-\d\d$/);
  assert.match(sif.filename, /^0000000123456\d{12}\.SIF$/);
});

test("overtime of every kind is overtime in the file, and its hours are no days of leave", () => {
  const hours = (count: number) => ({ quantityMicros: count * 1_000_000 });
  const payslip = slip(ali, "2035-01", [line("item-basic-salary", 500_000), line("item-overtime-pay", 15_625, hours(6)), line("item-overtime-night", 12_500, hours(4)), line("item-overtime-rest-day", 25_000, hours(8))]);
  const [edr, evp] = records(file(pay([{ payslipId: payslip, amountMinor: 553_125 }])).content);
  assert.deepEqual([edr.slice(7), evp.slice(7)], [["5000.00", "531.25", "0"], ["531.25", "0.00", "0.00"]]);
});

test("only what this payment pays goes in: a part payment is not sent in full", () => {
  const payslip = slip(sara, "2032-02", [line("item-basic-salary", 300_000)]);
  const first = pay([{ payslipId: payslip, amountMinor: 100_000 }]);
  const sif = file(first);
  assert.equal(records(sif.content)[0][7], "1000.00");
  assert.ok(sif.warnings.some((issue) => issue.message.startsWith("Sara Ahmed: less than 85%")));
  const second = file(pay([{ payslipId: payslip, amountMinor: 200_000 }]));
  assert.equal(second.totalMinor, 200_000);
  assert.ok(!second.warnings.some((issue) => /85%/.test(issue.message)), "both together are the whole wage");
});

test("gratuity never goes through WPS, and what the employee owes comes off it first", () => {
  const leaver = saveEmployee(businessId, userId, { name: "Last Month", ...details(3), joiningDate: "2024-01-01", leavingDate: "2032-03-15" });
  const advance = saveAdvance(businessId, userId, { employeeId: leaver, date: "2032-03-01", amountMinor: 60_000, deductFrom: "2032-03", bankAccountId: bank }, "post");
  const payslip = slip(leaver, "2032-03", [line("item-basic-salary", 50_000), line("item-overtime-pay", 20_000), line("item-eosb-gratuity", 900_000), line("item-advance-deduction", 60_000, { advanceId: advance })]);
  const sif = file(pay([{ payslipId: payslip, amountMinor: 910_000 }]));
  const [edr, evp] = records(sif.content);
  assert.deepEqual([edr[4], edr[5], edr[6], edr[7], edr[8]], ["2032-03-01", "2032-03-15", "15", "500.00", "200.00"]);
  assert.equal(evp[7], "200.00");
  assert.equal(sif.totalMinor, 70_000);
  assert.ok(sif.warnings.some((issue) => /8,400\.00 is end-of-service gratuity/.test(issue.message)));
  assert.ok(!sif.warnings.some((issue) => /85%/.test(issue.message)), "the wage itself is paid in full");
});

test("without gratuity, deductions come off the fixed pay first, and a low wage is pointed out", () => {
  const payslip = slip(ali, "2032-11", [line("item-basic-salary", 50_000), line("item-overtime-pay", 20_000), line("item-other-deduction", 60_000)]);
  const sif = file(pay([{ payslipId: payslip, amountMinor: 10_000 }]));
  assert.deepEqual(records(sif.content)[0].slice(7, 9), ["0.00", "100.00"]);
  assert.ok(sif.warnings.some((issue) => /Ali Khan: less than 85%/.test(issue.message)));
});

test("a payslip paid in parts: no part tells the bank the same wage, overtime or days twice", () => {
  const parts = slip(ali, "2033-01", [line("item-basic-salary", 100_000), line("item-overtime-pay", 50_000), line("item-unpaid-leave", 10_000, { quantityMicros: 3_000_000 })]);
  const [first, second] = [80_000, 60_000].map((amountMinor) => records(file(pay([{ payslipId: parts, amountMinor }])).content)[0].slice(7));
  assert.deepEqual([first, second], [["300.00", "500.00", "3"], ["600.00", "0.00", "0"]]);

  // The wage by WPS and the gratuity by transfer, whichever is recorded first.
  const wps = (id: string) => { const sif = file(id); return [sif.totalMinor, sif.errors.length]; };
  const final = [line("item-basic-salary", 100_000), line("item-eosb-gratuity", 900_000)];
  const one = slip(ali, "2033-02", final);
  const [wage, gratuity] = [100_000, 900_000].map((amountMinor) => pay([{ payslipId: one, amountMinor }]));
  assert.deepEqual([wps(wage), wps(gratuity)], [[100_000, 0], [0, 1]]);
  const two = slip(ali, "2033-03", final);
  const [gratuityFirst, wageLater] = [900_000, 100_000].map((amountMinor) => pay([{ payslipId: two, amountMinor }]));
  assert.deepEqual([wps(gratuityFirst), wps(wageLater)], [[0, 1], [100_000, 0]]);
  // The gratuity alone is known for what it is before the wage is paid, and halves hold the wage once.
  assert.deepEqual(wps(pay([{ payslipId: slip(ali, "2033-04", final), amountMinor: 900_000 }])), [0, 1]);
  const three = slip(ali, "2033-05", final);
  assert.deepEqual([500_000, 500_000].map((amountMinor) => wps(pay([{ payslipId: three, amountMinor }]))), [[100_000, 0], [0, 1]]);
});

test("a payment made later never changes a file already sent, whatever its date or amount", () => {
  const final = [line("item-basic-salary", 1_000_000), line("item-eosb-gratuity", 500_000)];
  /** The files as they are made one by one, then the same files made again at the end. */
  const files = (period: string, lines: ReturnType<typeof line>[], amounts: number[], dates: string[] = []) => {
    const payslipId = slip(ali, period, lines);
    const ids: string[] = [];
    const sent = amounts.map((amountMinor, index) => { ids.push(pay([{ payslipId, amountMinor }], dates[index] ? { date: dates[index] } : {})); return file(ids.at(-1)!).totalMinor; });
    assert.deepEqual(ids.map((id) => file(id).totalMinor), sent, "made again they are the same");
    return sent;
  };
  assert.deepEqual(files("2034-01", final, [300_000, 1_000_000, 200_000]), [300_000, 700_000, 0]);
  assert.deepEqual(files("2034-02", final, [800_000, 700_000], ["2034-04-20", "2034-04-10"]), [800_000, 200_000]);
  assert.deepEqual(files("2034-03", final, [500_000, 500_000, 500_000]), [0, 500_000, 500_000], "one payment of exactly the gratuity is the gratuity, not all of them");
  const overtime = files("2034-04", [line("item-basic-salary", 1_000_000), line("item-overtime-pay", 200_000)], [600_000, 600_000], ["2034-05-20", "2034-05-10"]);
  assert.deepEqual(overtime, [600_000, 600_000]);
  // The gratuity does not make a short wage look whole.
  const short = slip(ali, "2034-05", final);
  pay([{ payslipId: short, amountMinor: 500_000 }]);
  assert.ok(file(pay([{ payslipId: short, amountMinor: 400_000 }])).warnings.some((issue) => /less than 85%/.test(issue.message)));
});

test("a joiner's dates start on the joining day; one day alone can't be sent", () => {
  const joiner = saveEmployee(businessId, userId, { name: "Mid Month", ...details(4), joiningDate: "2032-04-21" });
  assert.deepEqual(records(file(pay([{ payslipId: slip(joiner, "2032-04", [line("item-basic-salary", 10_000)]), amountMinor: 10_000 }])).content)[0].slice(4, 7), ["2032-04-21", "2032-04-30", "10"]);
  const lastDay = saveEmployee(businessId, userId, { name: "Last Day", ...details(5), joiningDate: "2032-04-30" });
  const alone = file(pay([{ payslipId: slip(lastDay, "2032-04", [line("item-basic-salary", 1_000)], "2032-04-30"), amountMinor: 1_000 }]));
  assert.match(alone.warnings[0].message, /only one day/);
  assert.match(alone.errors[0].message, /Nothing in this payment/);
});

test("someone paid for a month they had already left does not stop the others' file", () => {
  const left = saveEmployee(businessId, userId, { name: "Left Before", ...details(7), joiningDate: "2030-01-01", leavingDate: "2032-11-15" });
  const day = saveEmployee(businessId, userId, { name: "One Day", ...details(8), joiningDate: "2032-12-31" });
  const sif = file(pay([ali, left, day].map((id) => ({ payslipId: slip(id, "2032-12", [line("item-leave-salary", 20_000)], "2032-12-31"), amountMinor: 20_000 }))));
  assert.deepEqual(sif.errors, []);
  assert.deepEqual(records(sif.content).filter(([type]) => type === "EDR").map((record) => record.slice(4, 7)), [["2032-12-01", "2032-12-31", "31"], ["2032-12-01", "2032-12-31", "31"]]);
  assert.equal(sif.totalMinor, 40_000);
  assert.deepEqual(sif.warnings.filter((issue) => /employed|one day/.test(issue.message)).map((issue) => issue.message.split(":")[0]), ["Left Before", "One Day"]);
});

test("one file is one month; two payslips of a month are one record; cash and bank staff stay out", () => {
  const cash = saveEmployee(businessId, userId, { name: "Paid Cash", payMethod: "cash" });
  const lines = [
    { payslipId: slip(ali, "2032-05", [line("item-basic-salary", 100_000)]), amountMinor: 100_000 },
    { payslipId: slip(ali, "2032-05", [line("item-bonus-commission", 25_000)]), amountMinor: 25_000 },
    { payslipId: slip(ali, "2032-06", [line("item-basic-salary", 100_000)]), amountMinor: 100_000 },
    { payslipId: slip(cash, "2032-05", [line("item-basic-salary", 90_000)]), amountMinor: 90_000 },
  ];
  slip(sara, "2032-05", [line("item-basic-salary", 300_000)]);
  const id = pay(lines);
  assert.deepEqual([file(id).period, file(id).periods], ["2032-06", ["2032-05", "2032-06"]]);
  const may = file(id, { period: "2032-05" });
  const [edr, evp, scr] = records(may.content);
  assert.deepEqual([edr[7], edr[8], evp[8], scr[5], scr[6], scr[7]], ["1000.00", "250.00", "250.00", "052032", "1", "1250.00"]);
  assert.ok(may.warnings.some((issue) => /still to be paid for May 2032: Sara Ahmed/.test(issue.message)));
  assert.match(file(pay([{ payslipId: slip(cash, "2032-07", [line("item-basic-salary", 1_000)]), amountMinor: 1_000 }])).errors[0].message, /No one in this payment is paid by WPS/);
});

test("wrong bank details are named per employee; free zone IDs and salary cards pass", () => {
  const wrong = (name: string, extra: object) => {
    const id = saveEmployee(businessId, userId, { name, ...details(6), ...extra });
    return file(pay([{ payslipId: slip(id, "2032-08", [line("item-basic-salary", 1_000)]), amountMinor: 1_000 }])).errors.map((issue) => issue.message);
  };
  assert.match(wrong("Short ID", { molPersonId: "123" })[0], /all 14 digits/);
  assert.match(wrong("No ID", { molPersonId: "" })[0], /all 14 digits/);
  assert.match(wrong("Bad IBAN", { iban: "AE000331234567890123456" })[0], /not valid/);
  assert.match(wrong("Home IBAN", { iban: "DE89370400440532013000" })[0], /accounts in the UAE/);
  assert.match(wrong("No IBAN", { iban: "" })[0], /enter the IBAN/);
  assert.match(wrong("Bad routing", { bankRoutingCode: "12" })[0], /9-digit routing code/);
  assert.deepEqual(wrong("Free zone", { molPersonId: "EZJ00000657854", iban: "1234567890123456" }), []);
  const twin = saveEmployee(businessId, userId, { name: "Twin", ...details(1) });
  const id = pay([{ payslipId: slip(ali, "2032-09", [line("item-basic-salary", 1_000)]), amountMinor: 1_000 }, { payslipId: slip(twin, "2032-09", [line("item-basic-salary", 1_000)]), amountMinor: 1_000 }]);
  assert.match(file(id).errors[0].message, /Twin has the same MOHRE person ID as Ali Khan/);
});

test("a downloaded file is in the activity log, without amounts", () => {
  const id = pay([{ payslipId: slip(ali, "2032-10", [line("item-basic-salary", 123_400)]), amountMinor: 123_400 }]);
  logWpsFile(businessId, userId, id, file(id));
  const entry = sqlite.prepare("SELECT summary, details_json AS details FROM activity_logs WHERE entity_id = ? AND action = 'exported'").get(id) as { summary: string; details: string };
  assert.match(entry.summary, /Downloaded the WPS file of SAL-\d+ for October 2032, 1 employee/);
  assert.ok(!/1[,.]?234[.,]?00|123400/.test(`${entry.summary}${entry.details}`));
});

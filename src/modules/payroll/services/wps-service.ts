import { getBusinessDb } from "@/core/db/business";
import { formatMoney, minorToDecimalString } from "@/core/format";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { isValidIban, normalizeIban } from "@/modules/banking/iban";
import { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { getBaseCurrency } from "@/modules/currency/currency";
import { wpsCompanyInputSchema, type WpsCompanyInput } from "../payroll-input";
import { WPS_PAID_SHARE, wageOf } from "../payroll-rules";
import { daysInPeriod, periodEnd, periodLabel, periodStart } from "../payroll-periods";
import { payslipPaidSql } from "./payroll-sql";

/**
 * The WPS salary file (SIF) of one salary payment, so what the bank is told to
 * pay is what the books say was paid. Layout: the Ministry of Labour standard
 * format in the banks' published guides (Dubai Islamic Bank v1.1, Emirates
 * Islamic 2021) and the Central Bank's Companies Responsibility Guide
 * (V2018-001); no newer public specification was found on 27 Dec 2026, so a
 * first file should be tried with the paying bank.
 *
 *   EDR  one per employee: ID, their bank's routing code, account, pay start,
 *        pay end, days, fixed pay, variable pay, days of unpaid leave
 *   EVP  right after it when there is variable pay: housing, conveyance,
 *        medical, annual passage, overtime, other allowances, leave encashment
 *   SCR  last: employer ID, routing code, date, time, salary month, number of
 *        EDRs, total, AED, reference
 *
 * One file holds one salary month. Gratuity may not be paid through WPS, so it
 * is left out and named. A payslip paid in parts is told part by part: each
 * file holds what the payments before it did not.
 */

/** `company`: one of the company's own numbers, typed in the window where the file is made. */
export type WpsIssue = { message: string; employeeId?: string; company?: "establishmentId" | "routingCode" };
type WpsRow = {
  employeeId: string;
  employeeName: string;
  uniqueId: string;
  routingCode: string;
  account: string;
  start: string;
  end: string;
  days: number;
  fixedMinor: number;
  overtimeMinor: number;
  leaveMinor: number;
  otherMinor: number;
  unpaidDays: number;
};
export type WpsSifResult = {
  valid: boolean;
  /** Must be put right before the bank takes the file. */
  errors: WpsIssue[];
  /** Worth knowing; the file is made all the same. */
  warnings: WpsIssue[];
  filename: string;
  content: string;
  /** The salary months in the payment; the file is for `period`. */
  periods: string[];
  period: string;
  employeeCount: number;
  totalMinor: number;
};

type SourceLine = {
  payslipId: string; period: string; netMinor: number; settledMinor: number; amountMinor: number;
  employeeId: string; employeeName: string; payMethod: string; molPersonId: string | null; routingCode: string | null; iban: string | null; joiningDate: string | null; leavingDate: string | null;
};
type PayLine = { payslipId: string; type: "earnings" | "deduction"; itemKind: string | null; isVariable: number; amountMinor: number; quantityMicros: number | null; /** The month it corrects, when that is another: no days of leave in this one. */ correctsPeriod: string | null };

/** The file is in AED with two decimals, whatever the business shows. */
const aed = (minor: number) => minorToDecimalString(minor, "AED", 2);
const compact = (value: string | null | undefined) => (value ?? "").replace(/[\s-]+/g, "").toUpperCase();

/** MOHRE numbers are digits, padded with zeros to their length; free zones have IDs with letters, sent as they are. */
function employerId(raw: string | null | undefined) {
  const value = compact(raw);
  if (/^\d{1,13}$/.test(value)) return value.padStart(13, "0");
  return /^(?=.*[A-Z])[A-Z0-9]{5,35}$/.test(value) ? value : "";
}
const isRoutingCode = (value: string) => /^\d{9}$/.test(value);
const COMPANY_NUMBERS = { establishmentId: "the company's MOHRE establishment ID, up to 13 digits", routingCode: "the 9-digit routing code of the bank that pays the salaries" };

/** A short number is a typing mistake: padding it would pay under somebody else's ID. */
function employeeUniqueId(raw: string | null | undefined) {
  const value = compact(raw);
  return /^\d{14}$/.test(value) || /^(?=.*[A-Z])[A-Z0-9]{5,35}$/.test(value) ? value : "";
}

function readPayment(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], paymentId: string) {
  const payment = sqlite.prepare(`
    SELECT sp.payment_number AS number, sp.document_status AS status, sp.reference, ba.name AS account, ba.is_cash_account AS isCash
    FROM salary_payments sp INNER JOIN bank_accounts ba ON ba.id = sp.bank_account_id WHERE sp.id = ?
  `).get(paymentId) as { number: string; status: string; reference: string | null; account: string; isCash: number } | undefined;
  if (!payment) throw new Error("Salary payment not found.");
  if (payment.status === "void") throw new Error("This salary payment is cancelled.");
  const lines = sqlite.prepare(`
    SELECT p.id AS payslipId, p.period, p.net_amount_minor AS netMinor, p.settled_minor AS settledMinor, l.amount_minor AS amountMinor, e.id AS employeeId, e.name AS employeeName, e.pay_method AS payMethod,
      e.mol_person_id AS molPersonId, e.bank_routing_code AS routingCode, e.iban, e.joining_date AS joiningDate, e.leaving_date AS leavingDate
    FROM salary_payment_lines l INNER JOIN payslips p ON p.id = l.payslip_id INNER JOIN employees e ON e.id = p.employee_id
    WHERE l.payment_id = ? ORDER BY e.name COLLATE NOCASE, p.date
  `).all(paymentId) as SourceLine[];
  const payLines = new Map<string, PayLine[]>();
  for (const line of sqlite.prepare(`
    SELECT l.payslip_id AS payslipId, l.type, i.kind AS itemKind, COALESCE(i.is_variable, 0) AS isVariable, l.amount_minor AS amountMinor, l.quantity_micros AS quantityMicros, l.corrects_period AS correctsPeriod
    FROM payslip_lines l LEFT JOIN payslip_items i ON i.id = l.item_id WHERE l.payslip_id IN (SELECT payslip_id FROM salary_payment_lines WHERE payment_id = ?)
  `).all(paymentId) as PayLine[]) payLines.set(line.payslipId, [...(payLines.get(line.payslipId) ?? []), line]);
  // Every payment of these payslips, in the order they were posted; a draft comes last.
  const parts = new Map<string, Part[]>();
  for (const part of sqlite.prepare(`
    SELECT l.payslip_id AS payslipId, l.payment_id AS paymentId, l.amount_minor AS amountMinor
    FROM salary_payment_lines l INNER JOIN salary_payments sp ON sp.id = l.payment_id AND (sp.document_status = 'posted' OR sp.id = @id)
    WHERE l.payslip_id IN (SELECT payslip_id FROM salary_payment_lines WHERE payment_id = @id)
    ORDER BY sp.document_status = 'draft', sp.posted_at, sp.rowid
  `).all({ id: paymentId }) as (Part & { payslipId: string })[]) parts.set(part.payslipId, [...(parts.get(part.payslipId) ?? []), part]);
  return { payment, lines, payLines, parts };
}

type Part = { paymentId: string; amountMinor: number };

/**
 * What of a payslip's payment goes into the file, and how it splits. Payments
 * are taken in the order they were posted, each looking only at the ones before
 * it, so a payment made later never changes a file the bank already has. Each
 * pays what is left of the wage, then gratuity; one of exactly the gratuity
 * is the gratuity. What the employee owes comes off gratuity first, then off
 * the fixed pay, so no part is negative.
 */
function split(source: SourceLine, lines: readonly PayLine[], paymentId: string, made: readonly Part[]) {
  const sum = (matches: (line: PayLine) => boolean) => lines.reduce((total, line) => (line.type === "earnings" && matches(line) ? total + line.amountMinor : total), 0);
  const { wageMinor, gratuityMinor } = wageOf(lines, source.period);
  const wage = wageMinor - gratuityMinor;
  const throughWps = Math.max(0, Math.min(source.netMinor, wage));
  const overtime = sum((line) => line.itemKind === "overtime");
  const leave = sum((line) => line.itemKind === "leave_salary");
  const other = sum((line) => Boolean(line.isVariable) && line.itemKind !== "overtime" && line.itemKind !== "leave_salary" && line.itemKind !== "gratuity");
  const upTo = (toldMinor: number) => {
    let left = toldMinor;
    const take = (amount: number) => { const taken = Math.min(amount, left); left -= taken; return taken; };
    return { overtime: take(overtime), leave: take(leave), other: take(other), fixed: left };
  };

  let told = Math.min(source.settledMinor, throughWps);
  let gratuityLeft = source.netMinor - throughWps - (source.settledMinor - told);
  let mine = { from: told, to: told };
  for (const part of made) {
    const wageLeft = throughWps - told;
    const share = part.amountMinor === gratuityLeft && part.amountMinor !== wageLeft ? 0 : Math.min(part.amountMinor, wageLeft);
    if (part.paymentId === paymentId) mine = { from: told, to: told + share };
    told += share;
    gratuityLeft -= part.amountMinor - share;
  }
  const [before, after] = [upTo(mine.from), upTo(mine.to)];
  const unpaid = mine.from === 0 ? lines.filter((line) => line.itemKind === "unpaid_leave" && !line.correctsPeriod && line.amountMinor > 0) : [];
  return {
    fixedMinor: after.fixed - before.fixed, overtimeMinor: after.overtime - before.overtime, leaveMinor: after.leave - before.leave, otherMinor: after.other - before.other,
    outsideMinor: source.amountMinor - (mine.to - mine.from),
    unpaidDays: unpaid.reduce((days, line) => days + (line.quantityMicros ?? 0), 0) / 1_000_000,
    unpaidWithoutDays: unpaid.some((line) => !line.quantityMicros),
    /** All payments together leave the wage short of what WPS counts as paid. */
    under: told * 100 < wage * WPS_PAID_SHARE,
  };
}

export function generateWpsSifFile(businessId: string, userId: string, options: { paymentId: string; period?: string; reference?: string }): WpsSifResult {
  assertMutationPermission(businessId, userId, "payroll", "export");
  const { sqlite } = getBusinessDb(businessId, userId);
  const { payment, lines, payLines, parts } = readPayment(sqlite, options.paymentId);
  const errors: WpsIssue[] = [];
  const warnings: WpsIssue[] = [];
  const money = (minor: number) => formatMoney(minor, "AED");

  const wps = lines.filter((line) => line.payMethod === "wps");
  const periods = [...new Set(wps.map((line) => line.period))].sort();
  const period = options.period && periods.includes(options.period) ? options.period : periods.at(-1) ?? "";
  const included = wps.filter((line) => line.period === period);
  if (!included.length) errors.push({ message: "No one in this payment is paid by WPS." });
  if (getBaseCurrency(sqlite).code !== "AED") errors.push({ message: "WPS pays in AED only." });
  if (payment.isCash) warnings.push({ message: `This payment is from ${payment.account}, a cash account. WPS pays from a bank account in the company's name.` });

  const profile = getBusinessProfile(businessId, userId);
  const employer = employerId(profile.molEstablishmentId);
  const employerRouting = compact(profile.wpsBankRoutingCode);
  if (!employer) errors.push({ message: `Enter ${COMPANY_NUMBERS.establishmentId}.`, company: "establishmentId" });
  if (!isRoutingCode(employerRouting)) errors.push({ message: `Enter ${COMPANY_NUMBERS.routingCode}.`, company: "routingCode" });

  const rows = new Map<string, WpsRow>();
  const under: string[] = [];
  for (const line of included) {
    const name = line.employeeName;
    const issue = (message: string) => ({ message: `${name}: ${message}`, employeeId: line.employeeId });
    const pay = split(line, payLines.get(line.payslipId) ?? [], options.paymentId, parts.get(line.payslipId) ?? []);
    if (pay.outsideMinor > 0) warnings.push(issue(`${money(pay.outsideMinor)} is end-of-service gratuity, which can't be paid through WPS. It is left out of the file: pay it by an ordinary transfer.`));
    const amountMinor = pay.fixedMinor + pay.overtimeMinor + pay.leaveMinor + pay.otherMinor;
    if (amountMinor <= 0) continue;
    const absent = (line.joiningDate ?? "") > periodEnd(period) || (line.leavingDate ?? "9999") < periodStart(period);
    const start = !absent && line.joiningDate && line.joiningDate > periodStart(period) ? line.joiningDate : periodStart(period);
    const end = !absent && line.leavingDate && line.leavingDate < periodEnd(period) ? line.leavingDate : periodEnd(period);
    if (end <= start) {
      warnings.push(issue(`worked only one day in ${periodLabel(period)}, which the file can't hold. They are left out of it: pay this salary in another way.`));
      continue;
    }
    if (absent) warnings.push(issue(`was not employed in ${periodLabel(period)}, so the file gives the whole month as the period.`));
    if (pay.unpaidWithoutDays) warnings.push(issue("the unpaid leave has no number of days, so the file says none."));
    if (pay.under && !under.includes(name)) under.push(name);

    // Two payslips of the month (salary and a bonus) are one record.
    const before = rows.get(line.employeeId);
    if (before) {
      before.fixedMinor += pay.fixedMinor;
      before.overtimeMinor += pay.overtimeMinor;
      before.leaveMinor += pay.leaveMinor;
      before.otherMinor += pay.otherMinor;
      before.unpaidDays += pay.unpaidDays;
      continue;
    }
    const uniqueId = employeeUniqueId(line.molPersonId);
    const routingCode = compact(line.routingCode);
    const account = normalizeIban(line.iban);
    if (!uniqueId) errors.push(issue("enter all 14 digits of the MOHRE person ID."));
    if (!/^\d{9}$/.test(routingCode)) errors.push(issue("enter the 9-digit routing code of their bank."));
    // A salary card has a number of its own instead of an IBAN.
    if (!account) errors.push(issue("enter the IBAN."));
    else if (!/^\d{6,23}$/.test(account)) {
      if (!isValidIban(account)) errors.push(issue("the IBAN is not valid. Check it for a typing mistake."));
      else if (!account.startsWith("AE")) errors.push(issue("WPS pays only into accounts in the UAE. Enter a UAE IBAN or a salary card number, or pay them in another way."));
    }
    rows.set(line.employeeId, {
      employeeId: line.employeeId, employeeName: name, uniqueId, routingCode, account, start, end,
      days: Number(end.slice(8)) - Number(start.slice(8)) + 1,
      fixedMinor: pay.fixedMinor, overtimeMinor: pay.overtimeMinor, leaveMinor: pay.leaveMinor, otherMinor: pay.otherMinor, unpaidDays: pay.unpaidDays,
    });
  }
  if (included.length && !rows.size) errors.push({ message: "Nothing in this payment can go through WPS." });
  const ids = new Map<string, string>();
  for (const row of rows.values()) {
    const other = row.uniqueId && ids.get(row.uniqueId);
    if (other) errors.push({ message: `${row.employeeName} has the same MOHRE person ID as ${other}.`, employeeId: row.employeeId });
    ids.set(row.uniqueId, row.employeeName);
  }
  if (under.length) warnings.push({ message: `${under.join(", ")}: less than ${WPS_PAID_SHARE}% of the wage is paid. WPS may not count ${under.length === 1 ? "this salary" : "these salaries"} as paid in full.` });
  const waiting = period ? sqlite.prepare(`
    SELECT e.name FROM payslips p INNER JOIN employees e ON e.id = p.employee_id AND e.pay_method = 'wps'
    WHERE p.period = ? AND p.document_status = 'posted' AND p.net_amount_minor > ${payslipPaidSql("p")} AND p.id NOT IN (SELECT payslip_id FROM salary_payment_lines WHERE payment_id = ?)
    ORDER BY e.name COLLATE NOCASE
  `).all(period, options.paymentId) as { name: string }[] : [];
  if (waiting.length) warnings.push({ message: `Not in this payment and still to be paid for ${periodLabel(period)}: ${waiting.map((row) => row.name).join(", ")}.` });

  // Dated in Gulf time (UTC+4 all year).
  const now = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();
  const [date, time] = [now.slice(0, 10), now.slice(11, 19).replaceAll(":", "")];
  const reference = (options.reference || payment.reference || payment.number).replace(/[^\w/.-]+/g, " ").trim().slice(0, 35);
  const variableOf = (row: WpsRow) => row.overtimeMinor + row.leaveMinor + row.otherMinor;
  const totalMinor = [...rows.values()].reduce((sum, row) => sum + row.fixedMinor + variableOf(row), 0);
  const records = [...rows.values()].flatMap((row) => [
    ["EDR", row.uniqueId, row.routingCode, row.account, row.start, row.end, row.days, aed(row.fixedMinor), aed(variableOf(row)), Math.min(daysInPeriod(period), Math.round(row.unpaidDays))],
    ...(variableOf(row) > 0 ? [["EVP", row.uniqueId, row.routingCode, aed(0), aed(0), aed(0), aed(0), aed(row.overtimeMinor), aed(row.otherMinor), aed(row.leaveMinor)]] : []),
  ]);
  records.push(["SCR", employer, employerRouting, date, time.slice(0, 4), `${period.slice(5)}${period.slice(0, 4)}`, rows.size, aed(totalMinor), "AED", reference]);

  return {
    valid: errors.length === 0, errors, warnings, periods, period,
    filename: `${employer}${date.slice(2).replaceAll("-", "")}${time}.SIF`,
    content: `${records.map((record) => record.join(",")).join("\r\n")}\r\n`,
    employeeCount: rows.size, totalMinor,
  };
}

/**
 * The company's own numbers for the WPS file, kept in the business profile.
 * Whoever may post payroll fills in what is missing or can't be used; a number
 * that is right already is changed in Settings, by an administrator.
 */
export function saveWpsCompany(businessId: string, userId: string, input: WpsCompanyInput) {
  assertMutationPermission(businessId, userId, "payroll", "post");
  const data = wpsCompanyInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    // The profile has no row before anything of it is saved: it starts with what is shown until then.
    const now = new Date().toISOString();
    const { country, countryCode, dateFormat, financialYearStartMonth } = getBusinessProfile(businessId, userId);
    sqlite.prepare("INSERT OR IGNORE INTO business_profile (id, country, country_code, date_format, financial_year_start_month, created_at, updated_at) VALUES ('default', ?, ?, ?, ?, ?, ?)").run(country, countryCode, dateFormat, financialYearStartMonth, now, now);
    const current = sqlite.prepare("SELECT mol_establishment_id AS establishmentId, wps_bank_routing_code AS routingCode FROM business_profile WHERE id = 'default'").get() as { establishmentId: string | null; routingCode: string | null };
    const isRight = { establishmentId: (value: string | null) => employerId(value) !== "", routingCode: (value: string | null) => isRoutingCode(compact(value)) };
    const next = { ...current };
    for (const key of ["establishmentId", "routingCode"] as const) {
      const value = data[key];
      if (!value) continue;
      if (!isRight[key](value)) throw new Error(`Enter ${COMPANY_NUMBERS[key]}.`);
      if (isRight[key](current[key]) && compact(current[key]) !== compact(value)) throw new Error("This number was entered meanwhile. An administrator can change it in Settings > Salary file (WPS).");
      next[key] = compact(value);
    }
    sqlite.prepare("UPDATE business_profile SET mol_establishment_id = ?, wps_bank_routing_code = ?, updated_at = ? WHERE id = 'default'").run(next.establishmentId, next.routingCode, now);
    recordActivity(businessId, { userId, action: "settings_changed", entityType: "business_profile", entityId: "default", entityNumber: "WPS", summary: "Entered the company's numbers for the WPS file", sqlite });
  }).immediate();
}

/** Notes in the activity log that a file left the app. */
export function logWpsFile(businessId: string, userId: string, paymentId: string, file: WpsSifResult) {
  assertMutationPermission(businessId, userId, "payroll", "export");
  const { sqlite } = getBusinessDb(businessId, userId);
  const { number } = sqlite.prepare("SELECT payment_number AS number FROM salary_payments WHERE id = ?").get(paymentId) as { number: string };
  recordActivity(businessId, {
    userId, action: "exported", entityType: "salary_payment", entityId: paymentId, entityNumber: number,
    summary: `Downloaded the WPS file of ${number} for ${periodLabel(file.period)}, ${file.employeeCount} ${file.employeeCount === 1 ? "employee" : "employees"}`, details: { filename: file.filename }, sqlite,
  });
}

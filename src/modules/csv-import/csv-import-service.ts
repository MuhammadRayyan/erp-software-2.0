import type Database from "better-sqlite3";
import { ZodError } from "zod";
import { getBusinessDb } from "@/core/db/business";
import { withLookupMemo } from "@/core/db/lookup-memo";
import { isDateOnly } from "@/core/dates";
import { formatMoney, getBusinessTodayIso } from "@/core/format";
import { actionErrorMessage } from "@/lib/action-result";
import { decodeCsv, parseCsvAmount, parseCsvDate, parseCsvRecords } from "@/lib/csv-utils";
import { getAssetAccountOptions, getExpenseAccountOptions, getSalesAccountOptions, listAccounts } from "@/modules/accounting/services/account-service";
import { OPENING_BALANCE_EQUITY_ACCOUNT_ID, readOpeningBalances, saveOpeningBalances } from "@/modules/accounting/services/opening-balances-service";
import { allocateNumber } from "@/modules/accounting/services/numbering-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { getBaseCurrency } from "@/modules/currency/currency";
import { createCustomer } from "@/modules/customers/customer-service";
import { COUNTRY_OPTIONS } from "@/modules/einvoicing/domain/codelists";
import type { InventoryItemInput } from "@/modules/inventory/inventory-item-input";
import { newInventoryItemInput, saveInventoryItem } from "@/modules/inventory/inventory-item-service";
import { comesUnderPensionLaw } from "@/modules/payroll/nationality";
import { departmentNameSchema, type EmployeeInput } from "@/modules/payroll/payroll-input";
import { createDepartment } from "@/modules/payroll/services/department-service";
import { saveEmployee } from "@/modules/payroll/services/employee-service";
import { saveLeave } from "@/modules/payroll/services/leave-service";
import { listPaymentTerms, termForDays } from "@/modules/payment-terms/payment-terms-service";
import { createSupplier } from "@/modules/suppliers/supplier-service";
import { listActiveUnitOptions } from "@/modules/units-of-measure/uom-service";
import { matchUnit } from "@/modules/units-of-measure/unit-words";
import { assertImportPermission } from "./import-access";
import {
  IMPORT_DEFINITIONS,
  IMPORT_TOO_LARGE,
  mappingProblem,
  matchHeadings,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_ROWS,
  type ImportField,
  type ImportFile,
  type ImportMapping,
  type ImportResult,
  type ImportRow,
  type ImportType,
} from "./import-definitions";

type Sqlite = Database.Database;
type Values = Record<string, string | boolean>;
type FileRow = { row: number; cells: Record<string, string> };

const ENTITY_TYPES: Record<ImportType, string> = { customers: "customer", suppliers: "supplier", inventory_items: "inventory_item", employees: "employee", opening_balances: "opening_balances" };

/** Names are the same whatever their case and spaces. */
const sameName = (value: string) => value.normalize("NFKC").toLowerCase().replace(/\s+/g, "");

function readFile(bytes: Uint8Array) {
  if (bytes.byteLength > MAX_IMPORT_BYTES) throw new Error(IMPORT_TOO_LARGE);
  // An .xlsx is a zip; an old .xls starts with D0 CF.
  if ((bytes[0] === 0x50 && bytes[1] === 0x4b) || (bytes[0] === 0xd0 && bytes[1] === 0xcf)) throw new Error("This is an Excel workbook. Save it as CSV in Excel, then choose the CSV file.");
  const text = decodeCsv(bytes);
  if (text.includes("\0")) throw new Error("This is not a CSV file.");
  const [heading, ...rows] = parseCsvRecords(text);
  if (!heading) throw new Error("The file is empty.");
  if (!rows.length) throw new Error("The file has headings but no rows under them.");
  if (rows.length > MAX_IMPORT_ROWS) throw new Error(`A file can have up to ${MAX_IMPORT_ROWS.toLocaleString("en")} rows. This one has ${rows.length.toLocaleString("en")}, so split it into smaller files.`);
  return { headings: heading.cells, rows };
}

/** Reads the file's headings and proposes which column fills which field. Nothing is checked or saved. */
export function inspectImportFile(businessId: string, userId: string, type: ImportType, bytes: Uint8Array): ImportFile {
  assertImportPermission(businessId, userId, type);
  const { headings, rows } = readFile(bytes);
  const { sqlite } = getBusinessDb(businessId, userId);
  return {
    headings,
    mapping: matchHeadings(type, headings),
    rowCount: rows.length,
    ...(type === "opening_balances" ? { date: openingBalancesDate(sqlite) ?? getBusinessTodayIso() } : {}),
  };
}

const openingBalancesDate = (sqlite: Sqlite) =>
  sqlite.prepare("SELECT opening_balances_date FROM business_accounting_settings WHERE id = 'default'").pluck().get() as string | null | undefined;

/** Finds a record by its names, the first kind (a code) before the next; two records of one name can't be told apart. */
function finder(options: { id: string; names: string[] }[], unknown: string) {
  const found = new Map<string, string | null>();
  for (let kind = 0; options.some(({ names }) => kind < names.length); kind += 1) {
    const ofKind = new Map<string, string | null>();
    for (const { id, names } of options) if (kind < names.length) ofKind.set(sameName(names[kind]), ofKind.has(sameName(names[kind])) ? null : id);
    for (const [name, id] of ofKind) if (!found.has(name)) found.set(name, id);
  }
  return (value: string) => {
    const id = found.get(sameName(value));
    if (id === null) throw new Error("More than one has this name");
    if (!id) throw new Error(unknown);
    return id;
  };
}

const COUNTRY_NAMES: Record<string, string[]> = {
  AE: ["UAE", "U.A.E.", "U.A.E", "Emirates"], GB: ["UK", "United Kingdom", "Great Britain", "England"], US: ["USA", "United States", "America"], SA: ["KSA"],
  KR: ["South Korea", "Korea"], RU: ["Russia"], VN: ["Vietnam"], IR: ["Iran"], SY: ["Syria"], TZ: ["Tanzania"], TR: ["Türkiye"], PS: ["Palestine"], TW: ["Taiwan"], VE: ["Venezuela"], BO: ["Bolivia"], MD: ["Moldova"], LA: ["Laos"],
};
const findCountry = finder(COUNTRY_OPTIONS.map(({ value, label }) => ({ id: value, names: [value, label, ...(COUNTRY_NAMES[value] ?? [])] })), "No country has this name or code");

const choice = (choices: Record<string, string>, message: string) => (value: string) => {
  const chosen = choices[sameName(value)];
  if (!chosen) throw new Error(message);
  return chosen;
};
const readItemType = choice({ g: "G", goods: "G", good: "G", product: "G", inventory: "G", s: "S", service: "S", services: "S", b: "B", both: "B", goodsandservices: "B" }, "Use Goods, Services, or Goods and services");
const readActive = choice({ active: "yes", yes: "yes", true: "yes", "1": "yes", inactive: "no", no: "no", false: "no", "0": "no" }, "Use Active or Inactive");

const readYesNo = choice({ yes: "yes", y: "yes", true: "yes", "1": "yes", no: "no", n: "no", false: "no", "0": "no" }, "Use Yes or No");

const readPayMethod = choice({
  wps: "wps", wpstransfer: "wps", wagesprotectionsystem: "wps",
  bank: "bank", banktransfer: "bank", "bank-transfer": "bank", bankaccount: "bank", transfer: "bank", wiretransfer: "bank", cash: "cash", cashinhand: "cash", bycash: "cash",
}, "Use WPS, Bank transfer or Cash");

// In the order they go into the employee's own lists, so a problem there leads back to its column.
const SALARY_COLUMNS = [
  { key: "basicSalary", itemId: "item-basic-salary" }, { key: "housingAllowance", itemId: "item-housing-allowance" },
  { key: "transportAllowance", itemId: "item-transport-allowance" }, { key: "otherAllowance", itemId: "item-other-allowance" },
];
const DOCUMENT_COLUMNS = [
  { type: "emirates_id", number: "emiratesId", expiryDate: "emiratesIdExpiry" }, { type: "passport", number: "passport", expiryDate: "passportExpiry" }, { type: "visa", number: "visa", expiryDate: "visaExpiry" },
] as const;
const employeeColumn = ([key, index, part]: PropertyKey[]): PropertyKey =>
  key === "payItems" ? SALARY_COLUMNS[Number(index)]?.key ?? key
    : key === "documents" ? DOCUMENT_COLUMNS[Number(index)]?.[part === "expiryDate" ? "expiryDate" : "number"] ?? key
      : key;

type Reader = (field: ImportField, cell: string) => string | boolean;
type Units = ReturnType<typeof listActiveUnitOptions>;

/** Units by code, name or another common word ("hour", "Piece", "mtr"); for the rest, what the person chose for the word. */
function unitReader(units: Units, chosen: Record<string, string>) {
  const byName = finder(units.map(({ id, code, name }) => ({ id, names: [code, name] })), "");
  const chosenFor = new Map(Object.entries(chosen).map(([word, id]) => [sameName(word), id]));
  /** Words that are no unit of the business, as the file writes them. */
  const unknown = new Map<string, string>();
  const read = (cell: string) => {
    let id = "";
    try { id = byName(cell); } catch { id = matchUnit(units, cell); }
    if (id) return id;
    if (!unknown.has(sameName(cell))) unknown.set(sameName(cell), cell);
    const choice = chosenFor.get(sameName(cell));
    if (!choice || !units.some((unit) => unit.id === choice)) throw new Error("Choose what this unit is");
    return choice;
  };
  return { read, unknown };
}

function cellReader(businessId: string, userId: string, type: ImportType, { code: currency, minor_unit: minorUnit }: ReturnType<typeof getBaseCurrency>, unit: (cell: string) => string): Reader {
  const byName = (accounts: { id: string; name: string }[], kind: string) => finder(accounts.map(({ id, name }) => ({ id, names: [name] })), `No active ${kind} account has this name`);
  const item = type === "inventory_items" ? {
    unit,
    salesAccount: byName(getSalesAccountOptions(businessId, userId), "income"),
    assetAccount: byName(getAssetAccountOptions(businessId, userId), "asset"),
    expenseAccount: byName(getExpenseAccountOptions(businessId, userId), "expense"),
  } : null;
  const { sqlite } = getBusinessDb(businessId, userId);
  const employee = type === "employees" ? {
    salaryItems: new Set(sqlite.prepare("SELECT id FROM payslip_items WHERE is_active = 1").pluck().all() as string[]),
    inactiveDepartments: new Set((sqlite.prepare("SELECT name FROM departments WHERE is_active = 0").pluck().all() as string[]).map(sameName)),
  } : null;
  const required = (value: string | null, message: string) => {
    if (value === null) throw new Error(message);
    return value;
  };
  return (field, cell) => {
    // 100235678900003 shown by Excel as 1.00236E+14: the other digits are gone.
    if (/^[-+]?\d(?:[.,]\d+)?E\+\d+$/i.test(cell)) throw new Error("Excel shortened this number and lost its digits. Format the column as Text in Excel, correct the number and save the CSV again");
    switch (field.kind) {
      case "text": return cell.replace(/\s*[\r\n]+\s*/g, ", ");
      case "multiline": return cell;
      case "amount": return required(parseCsvAmount(cell, currency), `Enter an amount in ${currency}, such as 1234.50`);
      case "quantity": return required(parseCsvAmount(cell), "Enter a number, such as 12.5");
      case "date": return required(parseCsvDate(cell), "Enter a date as DD/MM/YYYY or YYYY-MM-DD");
      case "days": return required(/^(?:due )?on receipt$/i.test(cell) ? "0" : /^(?:net\s*)?(\d+)(?:\s*days?)?$/i.exec(cell)?.[1] ?? null, "Enter a number of days");
      case "active": return readActive(cell) === "yes";
      case "yesNo": return readYesNo(cell) === "yes";
      // A balance can be below zero: more was taken than earned.
      case "leaveDays": {
        const days = required(/^(-?\d{1,3}(?:\.\d{1,2})?)(?:\s*days?)?$/i.exec(cell)?.[1] ?? null, "Enter a number of days, such as 12.5");
        if (Math.abs(Number(days)) > 400) throw new Error("Enter fewer days");
        return days;
      }
      case "country": return findCountry(cell);
      case "itemType": return readItemType(cell);
      case "payMethod": return readPayMethod(cell);
      case "salaryAmount": {
        const amount = required(parseCsvAmount(cell, currency), `Enter an amount in ${currency}, such as 1234.50`);
        if (amount.startsWith("-")) throw new Error("Enter 0 or more");
        if (/^\d{13}/.test(amount)) throw new Error("This amount is too large");
        const minor = parseCurrencyAmountToMinor(amount, minorUnit, "The amount");
        if (minor && !employee!.salaryItems.has(SALARY_COLUMNS.find(({ key }) => key === field.key)!.itemId)) throw new Error("This payslip item is inactive or deleted. Leave the column out");
        return String(minor);
      }
      case "department":
        if (!departmentNameSchema.safeParse(cell).success) throw new Error("Use at most 80 characters");
        if (employee!.inactiveDepartments.has(sameName(cell))) throw new Error("This department is inactive. Activate it, or correct the name in the file");
        return cell.replace(/\s+/g, " ");
      default: return item![field.kind](cell);
    }
  };
}

/** What is wrong with a cell: the field, what the file says there and why it can't be used. */
function problem(field: ImportField | undefined, cell: string | undefined, message: string) {
  const text = message.replace(/\.$/, "");
  if (!field) return text;
  return cell ? `${field.label} “${cell.length > 60 ? `${cell.slice(0, 60)}…` : cell}”: ${text}` : `${field.label}: ${text}`;
}

function problemsOf(error: unknown, fields: ImportField[], cells: Record<string, string>, already: ReadonlySet<string>): string[] {
  if (!(error instanceof ZodError)) return [problem(undefined, undefined, actionErrorMessage(error, "This row could not be saved."))];
  // One problem a cell: a quantity of -3 is both badly written and not above zero.
  const seen = new Set(already);
  return error.issues.filter(({ path: [key] }) => !seen.has(String(key)) && seen.add(String(key))).map((issue) => {
    const field = fields.find(({ key }) => key === issue.path[0]);
    // Zod's own wording ("Too big: expected string…") is for programmers.
    const message = issue.code === "too_big" && /^Too big/.test(issue.message)
      ? issue.origin === "string" ? `Use at most ${issue.maximum} characters` : `Use ${issue.maximum} or less`
      : /^(Too|Invalid)\b/.test(issue.message) ? "This can't be used here" : issue.message;
    return problem(field, field && cells[field.key], message);
  });
}

/** Undoes everything done inside it: how a preview runs the real import, and how one bad row keeps all rows out. */
class Undo extends Error {}

function undoable(sqlite: Sqlite, run: () => void) {
  try {
    withLookupMemo(() => sqlite.transaction(run).immediate());
  } catch (error) {
    if (!(error instanceof Undo)) throw error;
  }
}

/** Records created one by one through their own service, so its validation, defaults, permissions and postings apply. */
function importRecords(sqlite: Sqlite, fields: ImportField[], rows: FileRow[], read: Reader, options: {
  defaults: Values;
  /** The names a record goes by; one already in use skips the row, unless the row also fills `unless`. */
  names: { key: string; taken: string[]; unless?: string }[];
  noun: string;
  save: (values: Values) => void;
}): ImportRow[] {
  const inFile = new Map(options.names.map(({ key }) => [key, new Map<string, number>()]));
  const taken = options.names.map(({ key, taken: values, unless }) => ({ key, unless, values: new Set(values.map(sameName)) }));
  return rows.map(({ row, cells }) => {
    for (const { key, values, unless } of taken) {
      const name = sameName(cells[key] ?? "");
      if (!name || (unless && cells[unless])) continue;
      const label = fields.find((field) => field.key === key)!.label;
      const first = inFile.get(key)!.get(name);
      if (values.has(name)) return { row, cells, result: "skip", notes: [`${label} is already in your ${options.noun}`] };
      if (first) return { row, cells, result: "skip", notes: [`Same ${label.replace(/[A-Z][a-z]+/g, (word) => word.toLowerCase())} as row ${first}`] };
    }
    for (const { key } of taken) if (cells[key]) inFile.get(key)!.set(sameName(cells[key]), row);

    const notes: string[] = [];
    const unread = new Set<string>();
    const values: Values = { ...options.defaults };
    for (const field of fields) {
      const cell = cells[field.key] ?? "";
      if (!cell) { if (field.required) values[field.key] = ""; continue; }
      try {
        values[field.key] = read(field, cell);
      } catch (error) {
        notes.push(problem(field, cell, (error as Error).message));
        unread.add(field.key);
        // Kept blank, so a required field is not reported a second time below.
        if (field.required) values[field.key] = "";
      }
    }
    // Saved even when a cell could not be read, to list the row's other problems with it.
    try {
      sqlite.transaction(() => options.save(values))();
    } catch (error) {
      notes.push(...problemsOf(error, fields, cells, unread));
    }
    return { row, cells, result: notes.length ? "problem" : "add", notes };
  });
}

/** Employees, with their departments (added when new), monthly pay and documents. */
function importEmployees(businessId: string, userId: string, sqlite: Sqlite, fields: ImportField[], rows: FileRow[], read: Reader, noun: string) {
  const employees = sqlite.prepare("SELECT code, name FROM employees").all() as { code: string | null; name: string }[];
  const codes = employees.flatMap(({ code }) => code ?? []);
  const usedCodes = new Set([...codes, ...rows.map(({ cells }) => cells.code ?? "")].map(sameName));
  const departments = new Map((sqlite.prepare("SELECT id, name FROM departments").all() as { id: string; name: string }[]).map(({ id, name }) => [sameName(name), id]));
  /** The next number, passing over the IDs further down the file. */
  const nextCode = () => {
    let code: string;
    do code = allocateNumber(sqlite, "employee"); while (usedCodes.has(sameName(code)));
    return code;
  };
  const today = getBusinessTodayIso();
  /** Today, or for who has left their last day, and for who is still to start their first. */
  const balanceDay = (joined: string | null, left: string | null) => (left && left < today ? left : joined && joined > today ? joined : today);
  return importRecords(sqlite, fields, rows, read, {
    defaults: {},
    // Two people can have the same name; their Employee IDs tell them apart.
    names: [{ key: "code", taken: codes }, { key: "name", taken: employees.map(({ name }) => name), unless: "code" }],
    noun,
    save: (values) => {
      const text = (key: string) => (values[key] as string | undefined) ?? null;
      const department = text("department");
      const departmentId = department && (departments.get(sameName(department)) ?? createDepartment(businessId, userId, department));
      const { annualLeaveLeft, annualLeaveOn, ...rest } = values;
      try {
        const employeeId = saveEmployee(businessId, userId, {
          ...rest,
          gratuityEligible: values.gratuityEligible ?? !comesUnderPensionLaw(text("nationality")),
          code: text("code") ?? nextCode(),
          departmentId,
          payMethod: text("payMethod") ?? (values.iban || values.molPersonId ? "wps" : "cash"),
          payItems: SALARY_COLUMNS.map(({ key, itemId }) => ({ itemId, amountMinor: Number(text(key) ?? 0) })),
          documents: DOCUMENT_COLUMNS.map(({ type, number, expiryDate }) => ({ type, number: text(number), expiryDate: text(expiryDate) })),
        } as EmployeeInput);
        // The days left now, or on the day the file says: from then on the balance is worked out.
        const day = (annualLeaveOn as string | undefined) ?? balanceDay(text("joiningDate"), text("leavingDate"));
        if (annualLeaveLeft) saveLeave(businessId, userId, { employeeId, type: "balance", fromDate: day, toDate: day, daysMicros: Math.round(Number(annualLeaveLeft) * 1_000_000) });
      } catch (error) {
        throw error instanceof ZodError ? new ZodError(error.issues.map((issue) => ({ ...issue, path: [employeeColumn(issue.path)] }))) : error;
      }
      // Only now: a row that fails takes its new department back with it.
      if (department) departments.set(sameName(department), departmentId!);
    },
  });
}

/** Opening balances are one sheet: the file's accounts are added to what is already entered, and saved together. */
function importBalances(businessId: string, userId: string, sqlite: Sqlite, fields: ImportField[], rows: FileRow[], read: Reader, date: string) {
  const { minor_unit: minorUnit, code: currency } = getBaseCurrency(sqlite);
  const accounts = listAccounts(businessId, userId).filter((account) => account.isActive);
  const typeOf = new Map(accounts.map((account) => [account.id, account.type]));
  const findAccount = finder(accounts.map(({ id, name }) => ({ id, names: [name] })), "No active account has this name. Add it to the chart of accounts, or correct the name in the file");
  const { balances: entered } = readOpeningBalances(sqlite);
  const firstRow = new Map<string, number>();
  const added: { accountId: string; debitMinor: number; creditMinor: number }[] = [];

  // Each rule is the opening balances page's own: its save is tried and undone.
  const tryToSave = (balances: typeof added) => sqlite.transaction(() => {
    saveOpeningBalances(businessId, userId, date, balances);
    throw new Undo();
  })();
  const refusalOf = (balances: typeof added) => {
    try { tryToSave(balances); } catch (error) { if (!(error instanceof Undo)) return actionErrorMessage(error, "This balance could not be saved."); }
    return null;
  };
  const dateRefused = refusalOf([]);
  if (dateRefused) throw new Error(dateRefused);

  const results = rows.map(({ row, cells }): ImportRow => {
    const notes: string[] = [];
    const minor: Record<string, number> = { debit: 0, credit: 0, amount: 0 };
    for (const field of fields.filter(({ key }) => key in minor)) {
      const cell = cells[field.key];
      if (!cell) continue;
      try {
        const amount = String(read(field, cell));
        const size = parseCurrencyAmountToMinor(amount.replace("-", ""), minorUnit, field.label);
        minor[field.key] = amount.startsWith("-") ? -size : size;
      } catch (error) { notes.push(problem(field, cell, (error as Error).message)); }
    }
    const account = fields.find(({ key }) => key === "account")!;
    const cell = cells.account ?? "";
    if (!notes.length && Object.values(minor).every((amount) => amount === 0)) return { row, cells, result: "skip", notes: ["No amount"] };
    if (/^(grand )?totals?$/i.test(cell)) return { row, cells, result: "skip", notes: ["A total, not an account"] };
    let accountId = "";
    try {
      if (!cell) throw new Error("Enter an account");
      accountId = findAccount(read(account, cell) as string);
    } catch (error) { notes.push(problem(account, cell, (error as Error).message)); }
    if (accountId) {
      if (entered.has(accountId) && !notes.length) return { row, cells, result: "skip", notes: ["Already has an opening balance"] };
      const first = firstRow.get(accountId);
      // Skipping it would leave part of the balance out.
      if (first) notes.push(`${cell} is also on row ${first}. Give each account one row`);
      else firstRow.set(accountId, row);
      if (["income", "expense"].includes(typeOf.get(accountId)!)) notes.push("Income and expense accounts have no opening balance. Put the profit or loss so far in an equity account");
    }
    if (minor.amount && (minor.debit || minor.credit)) notes.push("Enter a debit, a credit or an amount, not several");
    if (!notes.length) {
      const balance = { accountId, debitMinor: minor.debit + Math.max(minor.amount, 0), creditMinor: minor.credit + Math.max(-minor.amount, 0) };
      const refused = refusalOf([balance]);
      if (refused) notes.push(problem(undefined, undefined, refused));
      else added.push(balance);
    }
    return { row, cells, result: notes.length ? "problem" : "add", notes };
  });

  if (added.length) {
    // The equity side of earlier balances is worked out again with the new ones.
    const kept = [...entered].filter(([accountId]) => accountId !== OPENING_BALANCE_EQUITY_ACCOUNT_ID).map(([accountId, balance]) => ({ accountId, ...balance }));
    saveOpeningBalances(businessId, userId, date, [...kept, ...added]);
  }
  const difference = added.reduce((sum, line) => sum + line.debitMinor - line.creditMinor, 0);
  const note = difference && results.every(({ result }) => result !== "problem") ? `${difference > 0 ? "Debits" : "Credits"} are ${formatMoney(Math.abs(difference), currency, minorUnit)} more. The difference goes to Opening Balance Equity.` : undefined;
  return { rows: results, note };
}

/**
 * Imports a CSV file, all rows or none. Without `commit` it does the same work
 * and undoes it, so the preview lists exactly what the import would run into.
 * Rows whose name is already in use are skipped; nothing existing is changed.
 */
export function importCsv(
  businessId: string,
  userId: string,
  type: ImportType,
  bytes: Uint8Array,
  options: { mapping: ImportMapping; /** The unit chosen for a word of the file that is none. */ units?: Record<string, string>; fileName?: string; date?: string; commit?: boolean },
): ImportResult {
  assertImportPermission(businessId, userId, type);
  const file = readFile(bytes);
  const { mapping } = options;
  const { fields: allFields, noun, singular } = IMPORT_DEFINITIONS[type];
  const refused = mappingProblem(type, mapping);
  if (refused) throw new Error(refused);
  const fields = allFields.filter(({ key }) => key in mapping);
  if (fields.some(({ key }) => !Number.isInteger(mapping[key]) || mapping[key] < 0 || mapping[key] >= file.headings.length)) throw new Error("A chosen column is not in the file. Choose the file again.");
  if (type === "opening_balances" && !isDateOnly(options.date ?? "")) throw new Error("Choose the opening balances date.");

  // An apostrophe before a value is Excel's mark for "text", not part of it.
  const rows: FileRow[] = file.rows.map(({ row, cells }) => ({ row, cells: Object.fromEntries(fields.map(({ key }) => [key, (cells[mapping[key]] ?? "").replace(/^'/, "").trim()])) }));
  const { sqlite } = getBusinessDb(businessId, userId);
  const units = type === "inventory_items" ? listActiveUnitOptions(businessId, userId) : [];
  const { read: readUnit, unknown: unknownUnits } = unitReader(units, options.units ?? {});
  const read = cellReader(businessId, userId, type, getBaseCurrency(sqlite), readUnit);
  const column = (sql: string) => sqlite.prepare(sql).pluck().all() as string[];

  let result!: ImportResult;
  undoable(sqlite, () => {
    let done: { rows: ImportRow[]; note?: string };
    if (type === "opening_balances") done = importBalances(businessId, userId, sqlite, fields, rows, read, options.date!);
    else if (type === "employees") done = { rows: importEmployees(businessId, userId, sqlite, fields, rows, read, noun) };
    else if (type === "inventory_items") {
      done = { rows: importRecords(sqlite, fields, rows, read, {
        defaults: newInventoryItemInput(businessId, userId),
        names: [{ key: "sku", taken: column("SELECT sku FROM inventory_items WHERE sku IS NOT NULL") }, { key: "name", taken: column("SELECT name FROM inventory_items") }],
        noun,
        // An item list says 0 for what is not in stock.
        save: (values) => { saveInventoryItem(businessId, userId, { ...values, ...(values.openingQuantity === "0" ? { openingQuantity: "", openingUnitCost: "" } : {}) } as InventoryItemInput); },
      }) };
    } else {
      const paymentTerms = listPaymentTerms(businessId, userId);
      done = { rows: importRecords(sqlite, fields, rows, read, {
        defaults: { countryCode: "AE", isActive: true },
        names: [{ key: "name", taken: column(`SELECT name FROM ${type}`) }],
        noun,
        save: (values) => {
          const { paymentTermsDays: days, ...rest } = values as Record<string, unknown>;
          const terms = days === undefined || days === "" ? {} : termForDays(paymentTerms, Number(days));
          (type === "customers" ? createCustomer : createSupplier)(businessId, userId, { ...rest, ...terms } as never);
        },
      }) };
    }
    const count = (kind: ImportRow["result"]) => done.rows.filter((row) => row.result === kind).length;
    result = { ...done, added: count("add"), skipped: count("skip"), problems: count("problem"), imported: false, ...(unknownUnits.size ? { units: { words: [...unknownUnits.values()], options: units.map(({ id, code, name }) => ({ value: id, label: `${code} — ${name}` })) } } : {}) };
    if (!options.commit || result.problems || !result.added) throw new Undo();
    recordActivity(businessId, {
      userId, action: "imported", entityType: ENTITY_TYPES[type],
      summary: `Imported ${result.added} ${result.added === 1 ? singular : noun} from ${options.fileName || "a CSV file"}`,
      details: { fileName: options.fileName ?? null, added: result.added, skipped: result.skipped }, sqlite,
    });
    result.imported = true;
  });
  return result;
}

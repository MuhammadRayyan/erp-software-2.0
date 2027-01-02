import { createHash } from "node:crypto";
import { z } from "zod";
import { formatDate } from "@/core/format";
import { parseCsvAmount, parseCsvDate, parseCsvRecords, type CsvRecord } from "@/lib/csv-utils";
import { parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { assertNotExcel, MAX_STATEMENT_BYTES, type StatementLeftOut, type StatementMapping } from "./statement-file";

const MAX_STATEMENT_ROWS = 5_000;
const COLUMNS_NEEDED = "Choose the date, the description and the amount, or both money in and money out.";

const column = z.string().optional().default("");
export const csvMappingSchema = z.object({
  date: z.string().min(1),
  valueDate: column,
  description: z.string().min(1),
  reference: column,
  amount: column,
  direction: column,
  debit: column,
  credit: column,
  balance: column,
  externalId: column,
  dateOrder: z.enum(["", "dmy", "mdy"]).optional().default(""),
}).superRefine((value, context) => {
  if (!value.amount && !(value.debit && value.credit)) context.addIssue({ code: "custom", path: ["amount"], message: COLUMNS_NEEDED });
});

/** `direction`, `balance` and `dateOrder` are newer than the rest: older callers and imports have none. */
export type CsvMapping = z.input<typeof csvMappingSchema>;
export type CsvTable = { headers: string[]; rows: string[][]; rowNumbers: number[] };

/* ------------------------------------------------------------------ columns */

type Field = Exclude<keyof StatementMapping, "dateOrder">;

/** First tier: the headings always known, in their old order, so a file imported before is read the same way. */
const HEADINGS: Record<Exclude<Field, "direction" | "balance">, readonly RegExp[]> = {
  date: [/^date$/i, /transaction.*date/i],
  valueDate: [/value.*date/i],
  description: [/description/i, /narration/i, /details/i],
  reference: [/reference/i, /^ref$/i],
  amount: [/^amount$/i, /signed.*amount/i],
  debit: [/debit/i, /withdrawal/i],
  credit: [/credit/i, /deposit/i],
  externalId: [/external.*id/i, /transaction.*id/i],
};
const MORE_HEADINGS: Partial<Record<Field, readonly RegExp[]>> = {
  date: [/(post|book|txn|trans|entry).*date|date.*(post|trans)/i, /\bdate\b(?!.*(from|to)\b)/i, /تاريخ/],
  description: [/narrative|particulars|remarks|memo|payee|beneficiary/i, /البيان|الوصف|التفاصيل/],
  reference: [/\bref\b|cheque|\bchq\b/i, /المرجع/],
  debit: [/\bdr\b|(money|paid|payments?)[\s_-]*out|^payments?$/i, /مدين/],
  credit: [/\bcr\b|(money|paid|payments?)[\s_-]*in\b|^receipts?$/i, /دائن/],
  balance: [/balance/i, /الرصيد/],
};
const EITHER_WAY = /(debit|\bdr\b|withdrawal).*(credit|\bcr\b|deposit)|(credit|\bcr\b|deposit).*(debit|\bdr\b|withdrawal)/i;

const DEBIT_WORDS = new Set(["d", "dr", "debit", "db", "withdrawal", "w", "out", "مدين"]);
const CREDIT_WORDS = new Set(["c", "cr", "credit", "deposit", "in", "دائن"]);
const directionWord = (value: string) => value.trim().toLowerCase().replace(/\.$/, "");
const saysDebit = (value: string) => DEBIT_WORDS.has(directionWord(value));
const saysCredit = (value: string) => CREDIT_WORDS.has(directionWord(value));
/** "D" beside "W" is a deposit, beside "C" a debit. */
const depositsAreD = (values: readonly string[]) => values.some((value) => directionWord(value) === "w");

const AMOUNT = /amount|المبلغ/i;
/** What was paid abroad, before the bank changed it into the account's currency. */
const ABROAD = /original|foreign|\bfcy\b|\bfx\b|exchange|(transaction|trans?|txn)\.?[\s_-]*(currency|curr?|ccy)\b/i;
const NOT_THE_PAYMENT = /balance|\b(fees?|charges?|commission|vat|tax|due|limit|minimum|points|rewards?|cashback|discount)\b/i;
const CHARGED = /billing|billed|charged|settle(d|ment)|posted|\blocal\b|\blcy\b/i;
const CURRENCIES = new Set(Intl.supportedValuesOf("currency"));

/** Whether a heading names the account's currency ("Amount (AED)"), or only another one. */
function headingCurrency(header: string, currency: string): "own" | "other" | null {
  if (!currency) return null;
  const words = header.split(/[^\p{L}]+/u);
  if (words.some((word) => word.toUpperCase() === currency || (currency === "AED" && /^(dhs?|dirhams?|درهم)$/i.test(word)))) return "own";
  return words.some((word) => CURRENCIES.has(word)) ? "other" : null;
}

/** The one column that is the amount on the account; "" when several could be. */
function amountHeading(headers: readonly string[], currency: string) {
  const all = headers.filter((header) => AMOUNT.test(header) && !ABROAD.test(header) && !NOT_THE_PAYMENT.test(header) && headingCurrency(header, currency) !== "other");
  const own = all.filter((header) => headingCurrency(header, currency) === "own");
  const possible = own.length ? own : all;
  for (const pattern of [CHARGED, ...HEADINGS.amount, AMOUNT]) {
    const found = possible.filter((header) => pattern.test(header));
    if (found.length) return found.length === 1 ? found[0] : "";
  }
  return "";
}

function findHeader(headers: readonly string[], patterns: readonly RegExp[] | undefined, allowed: (header: string) => boolean) {
  return patterns ? headers.find((header) => allowed(header) && patterns.some((pattern) => pattern.test(header))) ?? "" : "";
}

/** What the columns of the file most likely are; "" where nothing says so. */
export function guessMapping(table: CsvTable, currency = ""): StatementMapping {
  const { headers, rows } = table;
  const mapping: StatementMapping = { date: "", valueDate: "", description: "", reference: "", amount: "", direction: "", debit: "", credit: "", balance: "", externalId: "", dateOrder: "" };
  const used = new Set<string>();
  const take = (field: Field, header: string) => { mapping[field] = header; if (header) used.add(header); };
  const free = (header: string) => !used.has(header);

  // The DR/CR column is known by what stands in it. One word alone ("C" in a column "Status") needs the heading too.
  take("direction", headers.find((header, index) => {
    const values = rows.map((row) => row[index]).filter(Boolean);
    return values.length > 0 && values.every((value) => saysDebit(value) || saysCredit(value))
      && ((values.some(saysDebit) && (values.some(saysCredit) || (depositsAreD(values) && values.some((value) => directionWord(value) === "d")))) || EITHER_WAY.test(header) || /type|sign|indicator|^d\s*\/?\s*c$/i.test(header));
  }) ?? "");
  // Two columns of a kind, one for each currency: the account's own goes first, the other is never taken.
  const inOwnMoney = headers.filter((header) => !ABROAD.test(header) && headingCurrency(header, currency) !== "other")
    .sort((a, b) => Number(headingCurrency(b, currency) === "own") - Number(headingCurrency(a, currency) === "own"));
  const one = (header: string) => free(header) && !EITHER_WAY.test(header);
  const old = (field: keyof typeof HEADINGS, among = headers, allowed = free) => findHeader(among, HEADINGS[field], allowed);
  const more = (field: Field, among = headers, allowed = free) => findHeader(among, MORE_HEADINGS[field], allowed);

  take("balance", more("balance", inOwnMoney, (header) => free(header) && !/date/i.test(header)));
  const notValueDate = (header: string) => free(header) && !/value/i.test(header);
  take("date", old("date") || more("date", headers, notValueDate) || old("valueDate"));
  take("valueDate", old("valueDate"));
  if (old("amount")) take("amount", amountHeading(headers.filter(free), currency));
  if (!mapping.amount) {
    const debit = old("debit", inOwnMoney, one) || more("debit", inOwnMoney, one);
    const credit = old("credit", inOwnMoney, one) || more("credit", inOwnMoney, one);
    if (debit && credit && debit !== credit) { take("debit", debit); take("credit", credit); }
    else take("amount", amountHeading(headers.filter(free), currency) || headers.find((header) => free(header) && EITHER_WAY.test(header)) || "");
  }
  // "Debit" and "Credit" columns say it already.
  if (!mapping.amount) take("direction", "");
  take("description", old("description") || more("description"));
  take("reference", old("reference") || more("reference"));
  take("externalId", old("externalId"));
  return mapping;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export function mappingComplete(mapping: StatementMapping) {
  return Boolean(mapping.date && mapping.description && (mapping.amount || (mapping.debit && mapping.credit)));
}

/**
 * How the last import of this account with the same columns read them: what
 * somebody chose by hand stays chosen, and a file imported before is recognised
 * line by line. An import from before the DR/CR and balance columns were known
 * gets them from the headings.
 */
export function rememberedMapping(table: CsvTable, imports: readonly string[], currency = ""): StatementMapping | null {
  const guess = guessMapping(table, currency);
  for (const json of imports) {
    const { headers, ...stored } = JSON.parse(json) as Partial<StatementMapping> & { headers?: string[] };
    const before = Object.fromEntries(Object.entries(stored).map(([field, value]) => [field, oneLine(String(value))])) as Partial<StatementMapping>;
    const columns = Object.entries(before).filter(([field, value]) => field !== "dateOrder" && value).map(([, value]) => value);
    const same = headers ? headers.length === table.headers.length && headers.every((header, index) => header === table.headers[index]) : columns.every((name) => table.headers.includes(name!));
    if (!same) continue;
    const mapping = { ...guess, ...before };
    if (!headers) {
      const taken = new Set(columns);
      mapping.direction = mapping.amount && !taken.has(guess.direction) ? guess.direction : "";
      mapping.balance = taken.has(guess.balance) ? "" : guess.balance;
    }
    return mapping;
  }
  return null;
}

/* --------------------------------------------------------------------- file */

const cleanDate = (value: string) => value.trim().replace(/[T\s]+\d{1,2}:\d{2}(:\d{2})?(\.\d+)?\s*(am|pm|z)?$/i, "");
const readDate = (value: string, monthFirst: boolean) => parseCsvDate(cleanDate(value), { shortYear: true, monthFirst });
const isDate = (value: string) => readDate(value, false) !== null || readDate(value, true) !== null;

/** The row with a heading for the date and one for the amounts: a bank puts its name, the account and the period above it. */
function findHeading(records: readonly CsvRecord[]) {
  const isHeading = ({ cells }: CsvRecord) => {
    if (cells.some(isDate)) return false;
    const mapping = guessMapping({ headers: cells, rows: [], rowNumbers: [] });
    return Boolean(mapping.date && (mapping.amount || mapping.debit || cells.some((cell) => AMOUNT.test(cell))));
  };
  return records.findIndex(isHeading);
}

/** The table of a bank's CSV file: its headings and the rows under them. */
export function parseCsv(text: string): CsvTable {
  assertNotExcel(text);
  if (!text.trim()) throw new Error("The CSV file is empty.");
  if (Buffer.byteLength(text, "utf8") > MAX_STATEMENT_BYTES) throw new Error("CSV files can be up to 2 MB.");
  let records = parseCsvRecords(text);
  let heading = findHeading(records);
  if (heading < 0) {
    // The separator was told from the first line, which may be the bank's name.
    for (const separator of [",", ";", "\t"]) {
      let again: CsvRecord[];
      try { again = parseCsvRecords(text, separator); } catch { continue; }
      const found = findHeading(again);
      if (found >= 0) { records = again; heading = found; break; }
    }
  }
  // Headings nobody knows: the row above the first one with a date. No headings at all: "Column 1", "Column 2".
  if (heading < 0) heading = records.findIndex(({ cells }) => cells.length > 1 && cells.some(isDate)) - 1;
  if (heading === -2) heading = 0;
  const body = records.slice(heading + 1);
  const width = Math.max(heading >= 0 ? records[heading].cells.length : 0, ...body.map(({ cells }) => cells.length));
  const names = heading >= 0 ? records[heading].cells : [];
  const seen = new Set<string>();
  const headers = Array.from({ length: width }, (_, index) => {
    const name = oneLine(names[index] ?? "") || `Column ${index + 1}`;
    let unique = name;
    for (let count = 2; seen.has(unique.toLowerCase()); count += 1) unique = `${name} (${count})`;
    seen.add(unique.toLowerCase());
    return unique;
  // Cells without a heading and without a value are only the file's trailing commas.
  }).filter((_, index) => names[index] || body.some(({ cells }) => cells[index]));
  const kept = Array.from({ length: width }, (_, index) => index).filter((index) => names[index] || body.some(({ cells }) => cells[index]));
  const rows = body
    // A heading repeated at the top of every page.
    .filter(({ cells }) => !names.length || cells.some((cell, index) => cell !== (names[index] ?? "")))
    .map(({ row, cells }) => ({ row, cells: kept.map((index) => cells[index] ?? "") }));
  if (!rows.length) throw new Error("There are no payments in this file.");
  if (rows.length > MAX_STATEMENT_ROWS) throw new Error("A file can have up to 5,000 rows. Split it into two.");
  return { headers, rows: rows.map(({ cells }) => cells), rowNumbers: rows.map(({ row }) => row) };
}

/* --------------------------------------------------------------------- rows */

export type ParsedStatementRow = {
  row: number;
  transactionDate: string;
  valueDate: string | null;
  description: string;
  reference: string | null;
  amountMinor: number;
  externalId: string | null;
};

/** Whether the month comes first, told by a day above 12; `ambiguous` is a date that could be read both ways when none is. */
function dateOrder(values: readonly string[]) {
  let ambiguous = "";
  let monthFirst = false;
  for (const value of values) {
    const parts = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/.exec(cleanDate(value));
    if (!parts) continue;
    const [first, second] = [Number(parts[1]), Number(parts[2])];
    if (first > 12) return { ambiguous: "", monthFirst: false };
    if (second > 12) monthFirst = true;
    else if (first !== second) ambiguous ||= value;
  }
  return { ambiguous: monthFirst ? "" : ambiguous, monthFirst };
}

const NOTHING = /^[-–—]?$|^n\/?a$/i;

/** Signed minor units, `side` when the cell itself says DR or CR; null when it can't be read. */
function readAmount(text: string, currency: string, minorUnit: number): { minor: number; side: "debit" | "credit" | null } | null {
  const [, before, middle, after] = /^(?:(dr|cr)\b\.?)?(.*?)(?:(dr|cr)\.?)?$/i.exec(text.trim())!;
  const side = before || after ? (/^d/i.test(before || after) ? "debit" : "credit") : null;
  if (NOTHING.test(middle.trim())) return { minor: 0, side };
  const plain = parseCsvAmount(middle, currency);
  if (plain === null) return null;
  try {
    const minor = parseCurrencyAmountToMinor(plain.replace("-", ""), minorUnit);
    return { minor: plain.startsWith("-") && minor ? -minor : minor, side };
  } catch { return null; }
}

const DAY_OR_NUMBER = String.raw`(\s*[:.-])?(\s+(as\s+)?(of|on|at|from|dated))?(\s*\d[\d\s,./-]*|\s*\d{1,2}[\s-]*[a-z]{3,9}[\s-]*\d{2,4})?\s*$`;
/** What the account holds, not a payment: "OPENING BALANCE", "Balance brought forward", "B/F 01/12/2026", but not "B/F Properties rent". */
const BALANCE_LINE = new RegExp([
  String.raw`^(opening|closing|starting|ending|available|book|ledger)\s+(book\s+|ledger\s+)?balance\b(?!.*\b(payment|paid|invoice|inv|settlement|transfer)\b)`,
  String.raw`^(balance\s+)?(brought|carried)\s+(forward|down|over)\b`,
  String.raw`^(balance\s+)?([bc]\s*\/\s*[fd]|[bc]f)${DAY_OR_NUMBER}`,
  String.raw`^balance\s+([bc]d|[bc]\s*\/\s*o)${DAY_OR_NUMBER}`,
].join("|"), "i");
const TOTAL_LINE = /^((sub|grand|page|daily|day|monthly|month|period|net|debits?|credits?)[\s-]*)?totals?(\s+(no|number|count|value|amounts?|debits?|credits?|withdrawals?|deposits?|payments?|receipts?|money|paid|received|transactions?|in|out|for|of)\b.*)?[\s:.=]*$|^(ال)?[إا]جمالي|^المجموع/i;
const SAYS_TOTAL = /\btotals?\b/i;

/** `date` is the row's own or that of the row above: it only sorts. */
type Entry = { row: number; date: string; amountMinor: number | null; balanceMinor: number | null };

/** The rows whose balance isn't the one before plus their amount, for rows from the oldest to the newest. */
function balanceBreaks(entries: readonly Entry[], sign: 1 | -1 = 1) {
  let last: number | null = null;
  let sum = 0;
  let known = true;
  let compared = 0;
  const breaks: { row: number; from: number; sum: number; to: number }[] = [];
  for (const { row, amountMinor, balanceMinor } of entries) {
    if (amountMinor === null) known = false; else sum += sign * amountMinor;
    if (balanceMinor === null) continue;
    if (last !== null && known) {
      compared += 1;
      if (last + sum !== balanceMinor) breaks.push({ row, from: last, sum, to: balanceMinor });
    }
    last = balanceMinor;
    sum = 0;
    known = true;
  }
  return { breaks, compared };
}

/**
 * Whether each day can be sorted so that it leads from the balance of the day
 * before to that of the next: every row goes from one balance to another, and a
 * day is one walk over all of them. Returns where the last day can end.
 */
function walkDays(entries: readonly Entry[]): number[] | null {
  const days = new Map<string, Map<number, number>>();
  for (const { date, amountMinor, balanceMinor } of entries) {
    if (amountMinor === null || balanceMinor === null) return null;
    const turns = days.get(date) ?? new Map<number, number>();
    days.set(date, turns);
    turns.set(balanceMinor - amountMinor, (turns.get(balanceMinor - amountMinor) ?? 0) + 1);
    turns.set(balanceMinor, (turns.get(balanceMinor) ?? 0) - 1);
  }
  let at: number[] | null = null;
  for (const turns of days.values()) {
    const starts = [...turns].filter(([, count]) => count > 0);
    if (starts.length > 1 || (starts.length && starts[0][1] > 1)) return null;
    if (starts.length) {
      if (at && !at.includes(starts[0][0])) return null;
      at = [...turns].filter(([, count]) => count < 0).map(([balance]) => balance);
    } else {
      // The day ends where it began.
      at = (at ?? [...turns.keys()]).filter((balance) => turns.has(balance));
      if (!at.length) return null;
    }
  }
  return at;
}

export type BalanceCheck = { openingMinor: number; closingMinor: number } | { row: number; fromMinor: number; amountMinor: number; toMinor: number } | null;

/**
 * Whether the amounts lead from one balance to the next: this is what catches
 * payments read as receipts. The dates say which way the file is sorted. Banks
 * also sort the days one way and the rows of a day the other, or not at all,
 * so that is tried too. But read backwards, equal payments look like equal
 * receipts: when another order fits and the file's own would fit with every
 * sign turned, the signs are wrong. `compared` is 0 when nothing was checked.
 */
function checkBalance(entries: readonly Entry[], signed: boolean): { check: BalanceCheck; compared: number } {
  const first = entries.findIndex((entry) => entry.balanceMinor !== null);
  if (first < 0) return { check: null, compared: 0 };
  const backwards = [...entries].reverse();
  const byDate = (rows: readonly Entry[]) => [...rows].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const dates = entries.map((entry) => entry.date).filter(Boolean);
  const trend = dates.reduce((sum, date, index) => sum + (index ? Number(date > dates[index - 1]) - Number(date < dates[index - 1]) : 0), 0);
  const orders = [trend < 0 ? backwards : entries, byDate(entries), byDate(backwards), trend < 0 ? entries : backwards].map((rows) => ({ rows, ...balanceBreaks(rows) }));
  const [own] = orders;
  const total = (rows: readonly Entry[]) => rows.reduce((sum, entry) => sum + (entry.amountMinor ?? 0), 0);
  // A row that can't be read leaves no sum to show.
  const whole = entries.every((entry) => entry.amountMinor !== null);
  const fits = (closingMinor: number | null, compared: number) => ({ check: whole && closingMinor !== null ? { openingMinor: closingMinor - total(entries), closingMinor } : null, compared });
  const contradicts = () => {
    const { row, from, sum, to } = orders.filter(({ breaks }) => breaks.length).reduce((best, order) => (order.breaks.length < best.breaks.length ? order : best)).breaks[0];
    return { check: { row, fromMinor: from, amountMinor: sum, toMinor: to }, compared: own.compared };
  };
  if (own.breaks.length && (trend || !signed) && !balanceBreaks(own.rows, -1).breaks.length) return contradicts();
  const order = orders.find(({ breaks }) => !breaks.length);
  if (order) {
    const last = order.rows.findLastIndex((entry) => entry.balanceMinor !== null);
    return fits(order.rows[last].balanceMinor! + total(order.rows.slice(last + 1)), order.compared);
  }
  const ends = walkDays(orders[1].rows);
  return ends ? fits(ends.length === 1 ? ends[0] : null, entries.length) : contradicts();
}

const BOTH_WAYS = "Both money in and money out";
const shorten = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);

/**
 * How a minus under money out or money in is meant. "sign": it turns the
 * direction, a payment that was taken back. "style": the bank writes every
 * amount of the column so. "unclear": it could be both.
 */
type Minus = "sign" | "style" | "unclear";

/**
 * The payments of the file, in the account's currency, and every row that isn't
 * one with the reason. Nothing is thrown for a single row: the rest of the file
 * can be imported.
 */
export function mapCsvRows(table: CsvTable, mappingInput: unknown, currency = "AED", minorUnit = 2) {
  const parsed = csvMappingSchema.safeParse(mappingInput);
  if (!parsed.success) throw new Error(COLUMNS_NEEDED);
  const mapping = parsed.data;
  const at = (field: Field) => {
    if (!mapping[field]) return -1;
    const index = table.headers.indexOf(mapping[field]);
    if (index < 0) throw new Error(`The file has no column “${mapping[field]}”.`);
    return index;
  };
  const columns = { date: at("date"), valueDate: at("valueDate"), description: at("description"), reference: at("reference"), amount: at("amount"), direction: at("direction"), debit: at("debit"), credit: at("credit"), balance: at("balance"), externalId: at("externalId") };
  const order = dateOrder(table.rows.map((row) => row[columns.date]));
  const monthFirst = order.monthFirst || (Boolean(order.ambiguous) && mapping.dateOrder === "mdy");
  const deposits = columns.direction >= 0 && depositsAreD(table.rows.map((row) => row[columns.direction]));
  const cellOf = (cells: readonly string[], column: number) => (column >= 0 ? cells[column] : "");
  const number = (cells: readonly string[], column: number) => readAmount(cellOf(cells, column), currency, minorUnit);
  const dates = table.rows.map((row) => (row[columns.date] ? readDate(row[columns.date], monthFirst) : null));
  const lastDated = dates.findLastIndex(Boolean);

  /** Whether the amount column of this row says money out or in. */
  const sideOf = (cells: readonly string[]) => {
    const word = cellOf(cells, columns.direction);
    if (!word) return number(cells, columns.amount)?.side ?? null;
    return deposits && directionWord(word) === "d" ? "credit" : saysDebit(word) ? "debit" : saysCredit(word) ? "credit" : null;
  };
  const payments = table.rows.filter((cells, index) => dates[index] && !BALANCE_LINE.test(cells[columns.description].trim()));
  const everyMinus = (column: number) => {
    const amounts = column < 0 ? [] : payments.map((cells) => number(cells, column)?.minor ?? 0).filter(Boolean);
    return amounts.length > 0 && amounts.every((minor) => minor < 0);
  };
  const debitsWithout = columns.amount >= 0 && payments.some((cells) => (number(cells, columns.amount)?.minor ?? 0) > 0 && sideOf(cells) === "debit");

  /** The signed amount of a row, or why it can't be told. */
  const amountOf = (cells: readonly string[], minus: { debit: Minus; credit: Minus }): number | string => {
    if (columns.amount >= 0) {
      const amount = number(cells, columns.amount);
      if (!amount) return `Amount not understood: ${shorten(cells[columns.amount], 30)}`;
      const word = cellOf(cells, columns.direction);
      const side = sideOf(cells);
      if (columns.direction >= 0 && amount.minor && !side) return word ? `Neither debit nor credit: ${shorten(word, 30)}` : "Doesn’t say debit or credit";
      if (side && amount.minor < 0 && (side === "credit" || debitsWithout)) return `A minus and ${side} contradict each other`;
      return side === "debit" ? -Math.abs(amount.minor) : amount.minor;
    }
    const debit = number(cells, columns.debit);
    const credit = number(cells, columns.credit);
    if (!debit || !credit) return `Amount not understood: ${shorten(cells[debit ? columns.credit : columns.debit], 30)}`;
    if (debit.minor && credit.minor) return BOTH_WAYS;
    const [minor, how, direction] = debit.minor ? [debit.minor, minus.debit, -1] : [credit.minor, minus.credit, 1];
    if (minor < 0 && how === "unclear") return "Money in with a minus: could be money out";
    return direction * (how === "style" ? Math.abs(minor) : minor);
  };

  const readRows = (minus: { debit: Minus; credit: Minus }) => {
    const rows: ParsedStatementRow[] = [];
    const leftOut: StatementLeftOut[] = [];
    const entries: Entry[] = [];
    /** The day the rows above belong to; "" after a date that can't be read. */
    let above = "";
    let sortDate = "";

    table.rows.forEach((cells, index) => {
      const row = table.rowNumbers[index];
      const balance = number(cells, columns.balance);
      const balanceText = cellOf(cells, columns.balance);
      const balanceMinor = !balanceText || !balance || NOTHING.test(balanceText) ? null : balance.side === "debit" ? -Math.abs(balance.minor) : balance.minor;
      const leave = (reason: string, wrong = false) => { leftOut.push({ row, text: shorten(cells.filter(Boolean).join(" · "), 160), reason, wrong }); };
      // Something was paid here that isn't imported: the balance may jump at this row.
      const refuse = (reason: string) => { entries.push({ row, date: sortDate, amountMinor: null, balanceMinor }); leave(reason, true); };
      const text = cells[columns.description].trim();
      const reference = cellOf(cells, columns.reference).trim() || null;
      const amount = amountOf(cells, minus);

      let transactionDate = dates[index];
      if (transactionDate) above = transactionDate;
      else {
        const dateText = cells[columns.date];
        if (/^\d|^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*\d/i.test(dateText)) {
          above = "";
          return refuse(`Date not understood: ${shorten(dateText, 30)}`);
        }
        const paid = (text || reference) && (typeof amount === "number" ? amount !== 0 : amount !== BOTH_WAYS && [columns.amount, columns.debit, columns.credit].some((column) => /^([a-z]{3})?[^a-z]*\d/i.test(cellOf(cells, column))));
        if (!paid || cells.some((cell) => TOTAL_LINE.test(cell.trim()) || BALANCE_LINE.test(cell.trim()))) return leave("No date");
        // Some banks print the date only at the first payment of a day. Under the last date it may also be the bank's summary.
        if (dateText || !above || (index > lastDated && balanceMinor === null) || cells.some((cell) => SAYS_TOTAL.test(cell))) return refuse("No date");
        transactionDate = above;
      }
      sortDate = transactionDate;

      if (typeof amount === "string") return refuse(amount);
      const isBalance = BALANCE_LINE.test(text);
      const amountMinor = isBalance && (columns.balance < 0 || balanceMinor === null || Math.abs(balanceMinor) === Math.abs(amount)) ? 0 : amount;
      // `|| 0`: never minus zero.
      entries.push({ row, date: sortDate, amountMinor: amountMinor || 0, balanceMinor });
      if (!amountMinor) return leave(isBalance ? "A balance, not a payment" : "Amount is 0");
      rows.push({
        row, transactionDate,
        valueDate: cellOf(cells, columns.valueDate) ? readDate(cells[columns.valueDate], monthFirst) : null,
        description: text || reference || "No description",
        reference, amountMinor,
        externalId: cellOf(cells, columns.externalId).trim() || null,
      });
    });
    const signed = columns.amount < 0 || rows.some((row) => row.amountMinor < 0) || payments.some((cells) => sideOf(cells));
    return { rows, leftOut, ...checkBalance(entries, signed) };
  };

  // A minus in some rows of a column turns those. In all of them the balance tells what it means;
  // without one, money out with a minus is money out, and money in with a minus is asked about.
  const debits: Minus[] = everyMinus(columns.debit) ? ["style", "sign"] : ["sign"];
  const credits: Minus[] = everyMinus(columns.credit) ? ["sign", "style"] : ["sign"];
  const readings = debits.flatMap((debit) => credits.map((credit) => ({ debit, credit })));
  let read = readRows(readings[0]);
  if (credits.length > 1 && !read.compared) read = readRows({ debit: debits[0], credit: "unclear" });
  else if (read.check && "row" in read.check) read = readings.slice(1).map(readRows).find(({ check }) => !check || !("row" in check)) ?? read;

  const { rows, leftOut, check } = read;
  const bothWays = order.ambiguous ? { text: cleanDate(order.ambiguous), dmy: formatDate(readDate(order.ambiguous, false)!), mdy: formatDate(readDate(order.ambiguous, true)!) } : null;
  return { mapping, rows, leftOut, balance: check, dateQuestion: bothWays };
}
/* --------------------------------------------------------------- recognising */

const hash = (parts: readonly string[]) => createHash("sha256").update(parts.join("\u001f")).digest("hex");
const plain = (text: string) => oneLine(text.toLowerCase());

/**
 * What each line is recognised by when the file, or one that overlaps it, comes
 * again: the bank's own id, else account, date, amount and words. Equal lines
 * of one file are counted, so two equal payments on one day are two lines; the
 * first keeps the fingerprint lines have always had. Banks give a payment and
 * its fee the same id: the second is then told apart by its date and amount.
 */
export function statementFingerprints(bankAccountId: string, rows: readonly ParsedStatementRow[], stored: ReadonlyMap<string, { transactionDate: string; amountMinor: number }>) {
  const equal = new Map<string, number>();
  const taken = new Map<string, ParsedStatementRow>();
  return rows.map((row) => {
    const facts = [row.transactionDate, String(row.amountMinor)];
    const id = row.externalId?.trim().toLowerCase();
    let key = id ? hash([bankAccountId, "external", id]) : hash([bankAccountId, ...facts, plain(row.description), plain(row.reference ?? "")]);
    if (id) {
      const other = taken.get(key) ?? stored.get(key);
      if (other && (other.transactionDate !== row.transactionDate || other.amountMinor !== row.amountMinor)) key = hash([bankAccountId, "external", id, ...facts]);
      else taken.set(key, row);
    }
    const count = equal.get(key) ?? 0;
    equal.set(key, count + 1);
    return count ? hash([key, "equal", String(count)]) : key;
  });
}

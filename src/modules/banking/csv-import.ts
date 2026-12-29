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
  amount: [/amount/i, /المبلغ/],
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

function findHeader(headers: readonly string[], patterns: readonly RegExp[] | undefined, allowed: (header: string) => boolean) {
  return patterns ? headers.find((header) => allowed(header) && patterns.some((pattern) => pattern.test(header))) ?? "" : "";
}

/** What the columns of the file most likely are; "" where nothing says so. */
export function guessMapping(table: CsvTable): StatementMapping {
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
  const one = (header: string) => free(header) && !EITHER_WAY.test(header);
  const old = (field: keyof typeof HEADINGS, allowed = free) => findHeader(headers, HEADINGS[field], allowed);
  const more = (field: Field, allowed = free) => findHeader(headers, MORE_HEADINGS[field], allowed);

  take("balance", more("balance", (header) => free(header) && !/date/i.test(header)));
  const notValueDate = (header: string) => free(header) && !/value/i.test(header);
  take("date", old("date") || more("date", notValueDate) || old("valueDate"));
  take("valueDate", old("valueDate"));
  take("amount", old("amount"));
  if (!mapping.amount) {
    const debit = old("debit", one) || more("debit", one);
    const credit = old("credit", one) || more("credit", one);
    if (debit && credit && debit !== credit) { take("debit", debit); take("credit", credit); }
    else take("amount", more("amount") || headers.find((header) => free(header) && EITHER_WAY.test(header)) || "");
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
export function rememberedMapping(table: CsvTable, imports: readonly string[]): StatementMapping | null {
  const guess = guessMapping(table);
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
    return Boolean(mapping.date && (mapping.amount || mapping.debit));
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

/** "OPENING BALANCE", "Balance brought forward": what the account holds, not a payment. */
const BALANCE_LINE = /^((opening|closing|starting|ending|available|book|ledger)\s+(book\s+|ledger\s+)?balance|balance\s+(brought|carried|b|c)\b.*|(brought|carried)\s+forward|[bc]\s*\/\s*f)\b/i;

type Entry = { row: number; amountMinor: number | null; balanceMinor: number | null };

/** The first row whose balance isn't the one before plus its amount, for rows from the oldest to the newest. */
function balanceBreaks(entries: readonly Entry[]) {
  let last: number | null = null;
  let sum = 0;
  let known = true;
  let compared = 0;
  const breaks: { row: number; from: number; sum: number; to: number }[] = [];
  for (const { row, amountMinor, balanceMinor } of entries) {
    if (amountMinor === null) known = false; else sum += amountMinor;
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

export type BalanceCheck = { openingMinor: number; closingMinor: number } | { row: number; fromMinor: number; amountMinor: number; toMinor: number } | null;

/**
 * Whether the amounts lead from one balance to the next, whichever way the file
 * is sorted: this is what catches payments read as receipts. Rows of one day
 * may be in a strange order; then the whole must fit. Null: nothing to compare.
 */
function checkBalance(entries: readonly Entry[]): BalanceCheck {
  const withBalance = entries.filter((entry) => entry.balanceMinor !== null);
  if (!withBalance.length) return null;
  const orders = [[...entries], [...entries].reverse()].map((rows) => ({ rows, ...balanceBreaks(rows) }));
  const ends = (rows: readonly Entry[]) => {
    const first = rows.findIndex((entry) => entry.balanceMinor !== null);
    const last = rows.findLastIndex((entry) => entry.balanceMinor !== null);
    const sum = (list: readonly Entry[]) => list.reduce((total, entry) => total + (entry.amountMinor ?? 0), 0);
    return {
      openingMinor: rows[first].balanceMinor! - sum(rows.slice(0, first + 1)),
      closingMinor: rows[last].balanceMinor! + sum(rows.slice(last + 1)),
      moved: sum(rows.slice(first + 1, last + 1)),
      between: rows[last].balanceMinor! - rows[first].balanceMinor!,
    };
  };
  const whole = entries.every((entry) => entry.amountMinor !== null);
  const fits = orders.find(({ breaks }) => !breaks.length)
    ?? orders.find(({ rows }) => { const { moved, between } = ends(rows); return whole && moved !== 0 && moved === between; });
  if (fits) {
    // A row that can't be read leaves no sum to show.
    const { openingMinor, closingMinor } = ends(fits.rows);
    return whole ? { openingMinor, closingMinor } : null;
  }
  const { row, from, sum, to } = (orders[1].breaks.length < orders[0].breaks.length ? orders[1] : orders[0]).breaks[0];
  return { row, fromMinor: from, amountMinor: sum, toMinor: to };
}

const shorten = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);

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

  const rows: ParsedStatementRow[] = [];
  const leftOut: StatementLeftOut[] = [];
  const entries: Entry[] = [];

  table.rows.forEach((cells, index) => {
    const row = table.rowNumbers[index];
    const cell = (at: number) => (at >= 0 ? cells[at] : "");
    const leave = (reason: string, wrong = false) => { leftOut.push({ row, text: shorten(cells.filter(Boolean).join(" · "), 160), reason, wrong }); };
    const dateText = cell(columns.date);
    const transactionDate = dateText ? readDate(dateText, monthFirst) : null;
    if (!transactionDate) {
      const meantAsDate = /^\d|^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*\d/i.test(dateText);
      return leave(meantAsDate ? `Date not understood: ${shorten(dateText, 30)}` : "No date", meantAsDate);
    }
    const balance = readAmount(cell(columns.balance), currency, minorUnit);
    const balanceMinor = !cell(columns.balance) || !balance || NOTHING.test(cell(columns.balance)) ? null : balance.side === "debit" ? -Math.abs(balance.minor) : balance.minor;
    const refuse = (reason: string) => { entries.push({ row, amountMinor: null, balanceMinor }); leave(reason, true); };

    let amountMinor = 0;
    if (columns.amount >= 0) {
      const amount = readAmount(cell(columns.amount), currency, minorUnit);
      if (!amount) return refuse(`Amount not understood: ${shorten(cell(columns.amount), 30)}`);
      const word = cell(columns.direction);
      const side = !word ? amount.side : deposits && directionWord(word) === "d" ? "credit" : saysDebit(word) ? "debit" : saysCredit(word) ? "credit" : null;
      if (columns.direction >= 0 && amount.minor && !side) return refuse(word ? `Neither debit nor credit: ${shorten(word, 30)}` : "Doesn’t say debit or credit");
      if (side === "credit" && amount.minor < 0) return refuse("A minus and credit contradict each other");
      amountMinor = side === "debit" ? -Math.abs(amount.minor) : amount.minor;
    } else {
      const debit = readAmount(cell(columns.debit), currency, minorUnit);
      const credit = readAmount(cell(columns.credit), currency, minorUnit);
      if (!debit || !credit) return refuse(`Amount not understood: ${shorten(cell(debit ? columns.credit : columns.debit), 30)}`);
      if (debit.minor && credit.minor) return refuse("Both money in and money out");
      amountMinor = Math.abs(credit.minor) - Math.abs(debit.minor);
    }

    const text = cell(columns.description).trim();
    if (amountMinor && BALANCE_LINE.test(text) && (columns.balance < 0 || balanceMinor === null || Math.abs(balanceMinor) === Math.abs(amountMinor))) amountMinor = 0;
    // `|| 0`: never minus zero.
    entries.push({ row, amountMinor: amountMinor || 0, balanceMinor });
    if (!amountMinor) return leave(BALANCE_LINE.test(text) ? "A balance, not a payment" : "Amount is 0");
    const reference = cell(columns.reference).trim() || null;
    rows.push({
      row, transactionDate,
      valueDate: cell(columns.valueDate) ? readDate(cell(columns.valueDate), monthFirst) : null,
      description: text || reference || "No description",
      reference, amountMinor,
      externalId: cell(columns.externalId).trim() || null,
    });
  });
  const bothWays = order.ambiguous ? { text: cleanDate(order.ambiguous), dmy: formatDate(readDate(order.ambiguous, false)!), mdy: formatDate(readDate(order.ambiguous, true)!) } : null;
  return { mapping, rows, leftOut, balance: checkBalance(entries), dateQuestion: bothWays };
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

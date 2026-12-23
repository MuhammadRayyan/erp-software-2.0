import { createHash } from "node:crypto";
import { z } from "zod";
import { parseCsvDate, parseCsvRecords } from "@/lib/csv-utils";
import { parseMoneyToMinor } from "@/modules/accounting/calculations/money";
import { parseCurrencyAmountToMinor } from "@/modules/currency/conversion";

const MAX_STATEMENT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_STATEMENT_ROWS = 5_000;

export const csvMappingSchema = z.object({
  date: z.string().min(1),
  valueDate: z.string().optional().default(""),
  description: z.string().min(1),
  reference: z.string().optional().default(""),
  amount: z.string().optional().default(""),
  debit: z.string().optional().default(""),
  credit: z.string().optional().default(""),
  externalId: z.string().optional().default(""),
}).superRefine((value, context) => {
  if (!value.amount && !(value.debit && value.credit)) {
    context.addIssue({ code: "custom", path: ["amount"], message: "Map a signed Amount column or both Debit and Credit columns" });
  }
});

export type CsvMapping = z.infer<typeof csvMappingSchema>;
export type CsvTable = { headers: string[]; rows: string[][] };

export function parseCsv(text: string): CsvTable {
  if (!text.trim()) throw new Error("The CSV file is empty.");
  if (Buffer.byteLength(text, "utf8") > MAX_STATEMENT_FILE_BYTES) {
    throw new Error("CSV files can be up to 2 MB.");
  }
  const [headers, ...rows] = parseCsvRecords(text).map((record) => record.cells);
  if (!rows.length) throw new Error("The CSV needs a header row and at least one transaction row.");
  if (rows.length > MAX_STATEMENT_ROWS) throw new Error(`CSV imports are limited to ${MAX_STATEMENT_ROWS} rows.`);
  if (headers.some((header) => !header)) throw new Error("Every mapped CSV column needs a header.");
  if (new Set(headers.map((header) => header.toLowerCase())).size !== headers.length) {
    throw new Error("CSV column headers must be unique.");
  }
  return { headers, rows: rows.map((values) => headers.map((_, index) => values[index] ?? "")) };
}

function parseDate(value: string) {
  const date = parseCsvDate(value);
  if (!date) throw new Error(`Invalid statement date: ${value.trim() || "blank"}. Use YYYY-MM-DD or DD/MM/YYYY.`);
  return date;
}

function parseStatementAmount(value: string, label: string, minorUnit = 2) {
  const normalized = value.trim().replace(/\s/g, "").replace(/,/g, "");
  if (!normalized) return 0;
  const parenthesized = /^\((.*)\)$/.exec(normalized);
  const signed = parenthesized ? `-${parenthesized[1]}` : normalized;
  const sign = signed.startsWith("-") ? -1 : 1;
  const absolute = signed.replace(/^[+-]/, "");
  return sign * (minorUnit === 2 ? parseMoneyToMinor(absolute, label) : parseCurrencyAmountToMinor(absolute, minorUnit, label));
}

export type ParsedStatementRow = {
  transactionDate: string;
  valueDate: string | null;
  description: string;
  reference: string | null;
  amountMinor: number;
  externalId: string | null;
};

/** Amounts are parsed in the bank account currency's minor unit (2 by default). */
export function mapCsvRows(table: CsvTable, mappingInput: unknown, minorUnit = 2) {
  const mapping = csvMappingSchema.parse(mappingInput);
  const indexes = Object.fromEntries(Object.entries(mapping).map(([key, header]) => [key, header ? table.headers.indexOf(header) : -1])) as Record<keyof CsvMapping, number>;
  for (const required of ["date", "description"] as const) {
    if (indexes[required] < 0) throw new Error(`The ${required} column was not found in the CSV.`);
  }
  if (mapping.amount && indexes.amount < 0) throw new Error("The amount column was not found in the CSV.");
  if (!mapping.amount && (indexes.debit < 0 || indexes.credit < 0)) throw new Error("The debit or credit column was not found in the CSV.");
  const rows = table.rows.map((row, index): ParsedStatementRow => {
    const transactionDate = parseDate(row[indexes.date]);
    const valueDate = indexes.valueDate >= 0 && row[indexes.valueDate] ? parseDate(row[indexes.valueDate]) : null;
    const description = row[indexes.description].trim();
    if (!description) throw new Error(`Row ${index + 2}: the description is empty.`);
    let amountMinor: number;
    if (indexes.amount >= 0) amountMinor = parseStatementAmount(row[indexes.amount], `Row ${index + 2} amount`, minorUnit);
    else {
      const debit = Math.abs(parseStatementAmount(row[indexes.debit], `Row ${index + 2} debit`, minorUnit));
      const credit = Math.abs(parseStatementAmount(row[indexes.credit], `Row ${index + 2} credit`, minorUnit));
      if (debit > 0 && credit > 0) throw new Error(`Row ${index + 2}: enter a debit or a credit, not both.`);
      amountMinor = credit - debit;
    }
    if (amountMinor === 0) throw new Error(`Row ${index + 2}: the amount can’t be zero.`);
    return {
      transactionDate, valueDate, description,
      reference: indexes.reference >= 0 ? row[indexes.reference].trim() || null : null,
      amountMinor,
      externalId: indexes.externalId >= 0 ? row[indexes.externalId].trim() || null : null,
    };
  });
  return { mapping, rows };
}

export function statementFingerprint(bankAccountId: string, row: ParsedStatementRow) {
  if (row.externalId) {
    return createHash("sha256").update(`${bankAccountId}\u001fexternal\u001f${row.externalId.trim().toLowerCase()}`).digest("hex");
  }
  const normalizedDescription = row.description.toLowerCase().replace(/\s+/g, " ").trim();
  const reference = row.reference?.toLowerCase().replace(/\s+/g, " ").trim() ?? "";
  return createHash("sha256").update([
    bankAccountId, row.transactionDate, String(row.amountMinor), normalizedDescription,
    reference,
  ].join("\u001f")).digest("hex");
}

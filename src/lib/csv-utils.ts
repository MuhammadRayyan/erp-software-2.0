import { isDateOnly } from "@/core/dates";

/**
 * Core utility for sanitizing and formatting CSV data, with OWASP formula injection protection,
 * and for reading CSV files people upload.
 */

export function escapeCsvCell(cell: unknown): string {
  if (cell === null || cell === undefined) return "";
  if (typeof cell === "number") {
    return Number.isFinite(cell) ? String(cell) : "";
  }
  let str = String(cell);
  // Protect against CSV formula injection (OWASP CWE-1236) while keeping pure
  // signed numbers (e.g. "-125.00") numeric so Excel SUM() and charts work.
  const isPureSignedNumber = /^-?\d+(?:\.\d+)?$/.test(str);
  if (!isPureSignedNumber && /^[\s\r\n]*[=+@\t\r\n]|^[\s\r\n]*-(?!\d+(?:\.\d+)?$)/.test(str)) {
    str = `'${str}`;
  }
  // If it contains quotes, commas, or newlines, enclose in quotes and double internal quotes.
  if (str.includes('"') || str.includes(',') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function formatCsv(rows: (string | number | boolean | null | undefined)[][]): string {
  return rows.map((row) => row.map(escapeCsvCell).join(",")).join("\r\n");
}

/** Text of an uploaded CSV: UTF-8 (with or without BOM), Excel's "Unicode text", else Excel's Windows-1252. */
export function decodeCsv(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** Comma, semicolon or tab: the one the heading line has most of, outside quotes. */
function csvDelimiter(text: string): string {
  const counts: Record<string, number> = { ",": 0, ";": 0, "\t": 0 };
  let quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && (char === "\n" || char === "\r")) break;
    else if (!quoted && char in counts) counts[char] += 1;
  }
  return Object.keys(counts).reduce((best, char) => (counts[char] > counts[best] ? char : best));
}

export type CsvRecord = {
  /** The row's number in a spreadsheet (the headings are usually row 1). */
  row: number;
  cells: string[];
};

/** The non-empty records of a CSV file, trimmed. Throws when a quoted value never ends. */
export function parseCsvRecords(input: string): CsvRecord[] {
  const text = input.replace(/^\uFEFF/, "");
  const delimiter = csvDelimiter(text);
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let field = "";
  let quoted = false;
  let row = 1;
  const endRecord = () => {
    cells.push(field.trim());
    field = "";
    if (cells.some(Boolean)) records.push({ row, cells });
    cells = [];
    row += 1;
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[index + 1] === '"') { field += '"'; index += 1; }
      else quoted = false;
    } else if (char === '"' && !field.trim()) {
      // Only a quote that starts the value opens it: 5" pipe is plain text.
      field = "";
      quoted = true;
    } else if (char === delimiter) {
      cells.push(field.trim());
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      endRecord();
    } else field += char;
  }
  if (quoted) throw new Error("A quotation mark in the file is never closed, so its rows can't be read.");
  endRecord();
  return records;
}

/** DD/MM/YYYY (also with dots or dashes) or YYYY-MM-DD as YYYY-MM-DD; null when it is no such date. */
export function parseCsvDate(value: string): string | null {
  const text = value.trim();
  const match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text);
  const iso = match ? `${match[3]}-${match[2].padStart(2, "0")}-${match[1].padStart(2, "0")}` : text;
  return isDateOnly(iso) ? iso : null;
}

/**
 * An amount as people and spreadsheets write it ("1,234.50", "AED 1,234.50",
 * "(500)", "500-") as a plain decimal ("1234.5", "-500"); null when it is not
 * one. A decimal comma is refused: "1.234,50" must never be read as 1.2345.
 */
export function parseCsvAmount(value: string, currency = ""): string | null {
  let text = value.replace(/[\s\u200e\u200f]/g, "").replace(/\u2212/g, "-");
  const bracketed = /^\((.+)\)$/.exec(text);
  if (bracketed) text = bracketed[1];
  if (currency) {
    const symbol = currency === "AED" ? "(?:AED|Dhs?\\.?|\u062f\\.\u0625\\.?)" : currency;
    text = text.replace(new RegExp(`^([-+]?)${symbol}`, "i"), "$1").replace(new RegExp(`${symbol}(-?)$`, "i"), "$1");
  }
  const signed = /^([-+]?)([\d.,]+)(-?)$/.exec(text);
  if (!signed || (signed[3] && (signed[1] || bracketed)) || (bracketed && signed[1])) return null;
  // 1234.5, 1,234,567.5 or 12,34,567.5.
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3})?(?:\.\d+)?$/.test(signed[2])) return null;
  const [whole, fraction = ""] = signed[2].replace(/,/g, "").split(".");
  const digits = [whole.replace(/^0+(?=\d)/, "") || "0", fraction.replace(/0+$/, "")].filter(Boolean).join(".");
  return digits !== "0" && (bracketed || signed[1] === "-" || signed[3]) ? `-${digits}` : digits;
}

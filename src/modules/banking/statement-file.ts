/** What the browser and the server both know about a bank's CSV file. */

export type StatementMapping = {
  date: string;
  valueDate: string;
  description: string;
  reference: string;
  /** Signed, or without a sign beside a `direction` column. */
  amount: string;
  /** The column that says DR or CR. */
  direction: string;
  debit: string;
  credit: string;
  /** Not kept: the amounts are checked with it. */
  balance: string;
  externalId: string;
  /** "": told from the dates themselves, else the day comes first. */
  dateOrder: "" | "dmy" | "mdy";
};

export type StatementLeftOut = {
  /** The row's number in a spreadsheet. */
  row: number;
  text: string;
  reason: string;
  /** Something that looks like a payment and can't be read. */
  wrong: boolean;
};

export type StatementPreviewLine = {
  row: number;
  transactionDate: string;
  description: string;
  reference: string | null;
  amountMinor: number;
};

export type StatementPreview = {
  columns: { name: string; example: string }[];
  mapping: StatementMapping;
  /** Set when the columns or the balance don't make a statement; nothing can be imported then. */
  problem: string | null;
  /** The columns that say too little to choose by themselves. */
  chooseColumns: boolean;
  /** All days could be months: one date read both ways. */
  dateQuestion: { text: string; dmy: string; mdy: string } | null;
  /** The first of the new lines. */
  lines: StatementPreviewLine[];
  newCount: number;
  moneyInMinor: number;
  moneyOutMinor: number;
  balance: { openingMinor: number; closingMinor: number } | null;
  leftOut: StatementLeftOut[];
  leftOutCount: number;
};

export const MAX_STATEMENT_BYTES = 2 * 1024 * 1024;

const EXCEL_HINT = "Save the file as CSV in Excel first.";
const EXCEL_NAME = /\.(xlsx?|xlsm|xlsb|ods)$/i;

/** Why this file can't be a statement, before it is read; undefined when it can. */
export function statementFileProblem(name: string, size: number): string | undefined {
  if (EXCEL_NAME.test(name)) return EXCEL_HINT;
  if (!/\.csv$/i.test(name)) return "Choose a CSV file.";
  if (size > MAX_STATEMENT_BYTES) return "CSV files can be up to 2 MB.";
  return undefined;
}

/** An Excel file with .csv for a name: a zip archive or an old Office file, never text. */
export function assertNotExcel(text: string) {
  if (/^(PK[\u0003\u0005]|\u00d0\u00cf\u0011|\ufffd\ufffd\u0011)/.test(text) || text.slice(0, 1000).includes("\u0000")) throw new Error(EXCEL_HINT);
}

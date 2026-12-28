/**
 * Table layout of the sections printed on documents: column widths and the
 * total row, shared by the editor, the on-screen document and the PDF so all
 * three agree. Works on plain columns and rows, whatever they are stored as.
 */
export type TableGrid = {
  columns: { id?: string; label: string; width: number | null; align?: string }[];
  rows: { id?: string; cells: string[] }[];
  numberRows: boolean;
};

const NUMBER = /^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?$/;

function parseCellNumber(value: string): number | null {
  const text = value.trim();
  if (!text || !/\d/.test(text) || !NUMBER.test(text)) return null;
  const number = Number(text.replace(/,/g, ""));
  return Number.isFinite(number) ? number : null;
}

/** A column is numeric when it has values and every value is a number. */
function isNumericColumn(table: Pick<TableGrid, "rows">, index: number): boolean {
  const values = table.rows.map((row) => (row.cells[index] ?? "").trim()).filter(Boolean);
  return values.length > 0 && values.every((value) => parseCellNumber(value) !== null);
}

export const TOTAL_LABEL = "Total";

/** Width of the "#" column, in percent of the table. */
export const NUMBER_COLUMN_WIDTH = 5;

/**
 * Column widths in percent (summing to 100 with the "#" column). Columns with
 * a set width keep it; the rest share what is left, numbers narrow and longer
 * text wider.
 */
export function resolveColumnWidths(table: TableGrid): { numberColumn: number; columns: number[] } {
  const numberColumn = table.numberRows ? NUMBER_COLUMN_WIDTH : 0;
  const available = 100 - numberColumn;
  const weights = table.columns.map((column, index) => {
    const values = table.rows.map((row) => (row.cells[index] ?? "").trim()).filter(Boolean);
    if (isNumericColumn(table, index)) return Math.max(1, Math.min(2, column.label.length / 14));
    const average = values.length ? values.reduce((sum, value) => sum + Math.min(value.length, 80), 0) / values.length : 0;
    return Math.max(1.5, Math.min(5, Math.max(average, column.label.length) / 10));
  });
  const fixed = table.columns.reduce((sum, column) => sum + (column.width ?? 0), 0);
  const autoWeight = table.columns.reduce((sum, column, index) => sum + (column.width == null ? weights[index] : 0), 0);
  const autoCount = table.columns.filter((column) => column.width == null).length;
  // Set widths that leave too little for the others are scaled down.
  const minAuto = autoCount * 6;
  const fixedScale = fixed > 0 && fixed > available - minAuto ? Math.max(0, available - minAuto) / fixed : 1;
  const remaining = available - fixed * fixedScale;
  let widths = table.columns.map((column, index) =>
    column.width != null ? column.width * fixedScale : autoWeight > 0 ? (remaining * weights[index]) / autoWeight : 0,
  );
  const total = widths.reduce((sum, width) => sum + width, 0);
  if (total > 0 && Math.abs(total - available) > 0.01) widths = widths.map((width) => (width * available) / total);
  return { numberColumn, columns: widths.map((width) => Math.round(width * 100) / 100) };
}

function formatTotal(value: number, decimals: number): string {
  return value.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/** The total row: a sum under every numeric column and "Total" in the first text column. */
export function tableTotalRow(table: TableGrid): { label: "number" | number | null; cells: string[] } {
  const numeric = table.columns.map((_, index) => isNumericColumn(table, index));
  const cells = table.columns.map((_, index) => {
    if (!numeric[index]) return "";
    let sum = 0;
    let decimals = 0;
    let grouped = false;
    for (const row of table.rows) {
      const raw = (row.cells[index] ?? "").trim();
      const value = parseCellNumber(raw);
      if (value === null) continue;
      sum += value;
      decimals = Math.min(6, Math.max(decimals, raw.includes(".") ? raw.split(".")[1].length : 0));
      grouped ||= raw.includes(",");
    }
    const rounded = Math.round(sum * 10 ** decimals) / 10 ** decimals;
    return grouped ? formatTotal(rounded, decimals) : rounded.toFixed(decimals);
  });
  const firstText = numeric.findIndex((isNumber) => !isNumber);
  return { label: firstText >= 0 ? firstText : table.numberRows ? "number" : null, cells };
}

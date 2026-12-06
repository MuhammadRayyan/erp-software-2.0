import { z } from "zod";
import { isRichDocEmpty, richDocToPlainText, sanitizeRichDoc, type RichDoc } from "./rich-text";

/**
 * Custom sections a quote can carry above or below its line items (a table
 * such as a BOQ, or a block of formatted text), and its terms & conditions
 * sections. Both are stored on the document as JSON.
 */

/** Longest terms text an order or invoice can hold (its single terms box). */
export const DOCUMENT_TERMS_MAX = 10_000;

export const SECTION_LIMITS = { sections: 20, columns: 12, rows: 200, cell: 2_000, title: 200, terms: 30 } as const;

export type ColumnAlign = "left" | "center" | "right";
export type TableColumn = { id: string; label: string; width: number | null; align: ColumnAlign };
export type TableRow = { id: string; cells: string[] };
export type SectionPlacement = "above" | "below";

export type TableSection = {
  id: string;
  kind: "table";
  placement: SectionPlacement;
  title: string;
  columns: TableColumn[];
  rows: TableRow[];
  numberRows: boolean;
  totalRow: boolean;
  showOnPdf: boolean;
};
export type TextSection = {
  id: string;
  kind: "text";
  placement: SectionPlacement;
  title: string;
  body: RichDoc | null;
  /** Printed as a bordered table: the title in the first row, the text in the second. */
  showAsTable: boolean;
  /** With showAsTable: a "#" column numbering the text row. */
  numberRows: boolean;
  showOnPdf: boolean;
};
export type ContentSection = TableSection | TextSection;

/** One terms & conditions section on a document; title and text are copied from Settings when added. */
export type DocumentTermsSection = { id: string; sourceId: string | null; title: string; body: RichDoc | null };

const idSchema = z.string().trim().min(1).max(64);
const titleSchema = z.string().trim().max(SECTION_LIMITS.title, "Keep section titles under 200 characters").default("");
const richDocSchema = z.unknown().transform((value) => sanitizeRichDoc(value));

const tableColumnSchema = z.object({
  id: idSchema,
  label: z.string().trim().max(SECTION_LIMITS.title).default(""),
  width: z.number().min(3).max(95).nullable().default(null),
  align: z.enum(["left", "center", "right"]).default("left"),
});

const tableSectionSchema = z
  .object({
    id: idSchema,
    kind: z.literal("table"),
    placement: z.enum(["above", "below"]).default("above"),
    title: titleSchema,
    columns: z.array(tableColumnSchema).min(1, "A table needs at least one column").max(SECTION_LIMITS.columns, `A table can have up to ${SECTION_LIMITS.columns} columns`),
    rows: z
      .array(z.object({ id: idSchema, cells: z.array(z.string().max(SECTION_LIMITS.cell, "A table cell is too long")) }))
      .max(SECTION_LIMITS.rows, `A table can have up to ${SECTION_LIMITS.rows} rows`),
    numberRows: z.boolean().default(false),
    totalRow: z.boolean().default(false),
    showOnPdf: z.boolean().default(true),
  })
  .transform((table) => ({
    ...table,
    // Every row has exactly one cell per column.
    rows: table.rows.map((row) => ({ id: row.id, cells: table.columns.map((_, index) => (row.cells[index] ?? "").replace(/\r\n?/g, "\n")) })),
  }));

const textSectionSchema = z.object({
  id: idSchema,
  kind: z.literal("text"),
  placement: z.enum(["above", "below"]).default("above"),
  title: titleSchema,
  body: richDocSchema,
  showAsTable: z.boolean().default(false),
  numberRows: z.boolean().default(false),
  showOnPdf: z.boolean().default(true),
});

export const contentSectionsSchema = z
  .array(z.discriminatedUnion("kind", [tableSectionSchema, textSectionSchema]))
  .max(SECTION_LIMITS.sections, `A document can have up to ${SECTION_LIMITS.sections} sections`)
  .default([]);

export const documentTermsSectionsSchema = z
  .array(z.object({ id: idSchema, sourceId: z.string().max(64).nullable().default(null), title: titleSchema, body: richDocSchema }))
  .max(SECTION_LIMITS.terms)
  .default([]);

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return value ?? [];
  try {
    return JSON.parse(value);
  } catch {
    return [];
  }
}

/** Reads stored sections; a damaged value reads as no sections rather than failing the page. */
export function parseContentSections(value: unknown): ContentSection[] {
  const parsed = contentSectionsSchema.safeParse(parseJson(value));
  return parsed.success ? (parsed.data as ContentSection[]) : [];
}

export function parseDocumentTermsSections(value: unknown): DocumentTermsSection[] {
  const parsed = documentTermsSectionsSchema.safeParse(parseJson(value));
  return parsed.success ? (parsed.data as DocumentTermsSection[]) : [];
}

/** What is stored: null when there is nothing. */
export function serializeSections(sections: unknown[] | null | undefined): string | null {
  return sections && sections.length ? JSON.stringify(sections) : null;
}

/** Sections worth printing: hidden and empty ones are left out, and so are a table's blank rows. */
export function printableContentSections(sections: ContentSection[]): ContentSection[] {
  return sections
    .map((section) => (section.kind === "table" ? { ...section, rows: section.rows.filter((row) => row.cells.some((cell) => cell.trim())) } : section))
    .filter((section) => {
    if (!section.showOnPdf) return false;
    if (section.kind === "text") return Boolean(section.title.trim()) || !isRichDocEmpty(section.body);
    return section.rows.some((row) => row.cells.some((cell) => cell.trim())) || section.columns.some((column) => column.label.trim());
  });
}

export function printableTermsSections(sections: DocumentTermsSection[]): DocumentTermsSection[] {
  return sections.filter((section) => !isRichDocEmpty(section.body));
}

/** Terms as plain text with titles, e.g. when a quote becomes an order whose form has a single terms box. */
export function termsSectionsToPlainText(sections: DocumentTermsSection[]): string {
  return printableTermsSections(sections)
    .map((section) => [section.title.trim() ? `${section.title.trim()}:` : "", richDocToPlainText(section.body)].filter(Boolean).join("\n"))
    .join("\n\n");
}

// ---------------------------------------------------------------------------
// Every commercial document (quotes, orders, invoices, credit and debit notes)
// carries the same two section lists; these helpers keep them in one shape.

/** Spread into each document's input schema. */
export const documentSectionsShape = {
  contentSections: contentSectionsSchema,
  termsSections: documentTermsSectionsSchema,
};

/**
 * The stored `terms` text: the terms sections as plain text (for e-invoices,
 * emails and custom templates). Input without sections keeps its own text.
 */
export function documentTermsText(data: { termsSections?: unknown; terms?: string | null }): string | null {
  const fromSections = termsSectionsToPlainText(parseDocumentTermsSections(data.termsSections ?? [])).slice(0, DOCUMENT_TERMS_MAX);
  return fromSections || data.terms?.trim() || null;
}

/** Header columns for a document's sections. */
export function documentSectionColumns(data: { contentSections?: unknown; termsSections?: unknown; terms?: string | null }) {
  return {
    content_sections: serializeSections(parseContentSections(data.contentSections ?? [])),
    terms_sections: serializeSections(parseDocumentTermsSections(data.termsSections ?? [])),
    terms: documentTermsText(data),
  };
}

/** Form values for a stored document's sections (edit, duplicate, convert). */
export function documentSectionsInputOf(header?: { contentSections?: unknown; termsSections?: unknown; subject?: string | null } | null) {
  return {
    // Sales quotes, orders and invoices carry a subject along with their sections.
    subject: header?.subject ?? "",
    contentSections: parseContentSections(header?.contentSections ?? null),
    termsSections: parseDocumentTermsSections(header?.termsSections ?? null),
  };
}

// ---------------------------------------------------------------------------
// Table layout: column widths and the total row, shared by the editor, the
// on-screen document and the PDF so all three agree.

const NUMBER = /^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?$/;

export function parseCellNumber(value: string): number | null {
  const text = value.trim();
  if (!text || !/\d/.test(text) || !NUMBER.test(text)) return null;
  const number = Number(text.replace(/,/g, ""));
  return Number.isFinite(number) ? number : null;
}

/** A column is numeric when it has values and every value is a number. */
export function isNumericColumn(table: Pick<TableSection, "rows">, index: number): boolean {
  const values = table.rows.map((row) => (row.cells[index] ?? "").trim()).filter(Boolean);
  return values.length > 0 && values.every((value) => parseCellNumber(value) !== null);
}

/** Printed headings, the same on the PDF and the on-screen document. */
export const TERMS_HEADING = "TERMS & CONDITIONS";
export const TOTAL_LABEL = "Total";

/** Width of the "#" column, in percent of the table. */
export const NUMBER_COLUMN_WIDTH = 5;

/**
 * Column widths in percent (summing to 100 with the "#" column). Columns with
 * a set width keep it; the rest share what is left, numbers narrow and longer
 * text wider.
 */
export function resolveColumnWidths(table: Pick<TableSection, "columns" | "rows" | "numberRows">): { numberColumn: number; columns: number[] } {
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
export function tableTotalRow(table: Pick<TableSection, "columns" | "rows" | "numberRows">): { label: "number" | number | null; cells: string[] } {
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

/** Splits text pasted from Excel or Word (tab-separated, quoted cells allowed) into rows of cells. */
export function parsePastedGrid(text: string): string[][] {
  const source = text.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"' && cell === "") {
      quoted = true;
    } else if (char === "\t") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  row.push(cell);
  rows.push(row);
  return rows.map((cells) => cells.map((value) => value.trim()));
}

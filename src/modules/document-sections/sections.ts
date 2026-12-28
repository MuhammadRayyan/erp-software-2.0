import { z } from "zod";
import { IMAGE_LIMITS, IMAGE_SIZES, IMAGE_SIZE_DEFAULT, imageCount, type SectionImage } from "./section-images";
import { isRichDocEmpty, richDocProblem, richDocToPlainText, sanitizeRichDoc, type RichDoc, type RichInline, type RichTable, type RichTableCell } from "./rich-text";

/**
 * Custom sections a document can carry above or below its line items
 * (formatted text with its tables, such as a BOQ), and its terms &
 * conditions sections. Both are stored on the document as JSON. A section of
 * kind "table" is one from before texts could hold tables: it prints as it is
 * and opens in the form as a text (tablesAsFormattedText).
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
  /** Pictures, printed under the text (section-images.ts). */
  images?: SectionImage[];
};
export type ContentSection = TableSection | TextSection;

/** One terms & conditions section on a document; title and text are copied from Settings when added. */
export type DocumentTermsSection = { id: string; sourceId: string | null; title: string; body: RichDoc | null };

const idSchema = z.string().trim().min(1).max(64);
const titleSchema = z.string().trim().max(SECTION_LIMITS.title, "Keep section titles under 200 characters").default("");
/** A formatted text as input: cleaned, and refused (never cut) when it is too large. */
export const richDocSchema = z.unknown().transform((value, context) => {
  const doc = sanitizeRichDoc(value);
  const problem = richDocProblem(doc);
  if (problem) context.addIssue({ code: "custom", message: problem });
  return doc;
});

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
  images: z.array(z.object({ id: z.uuid(), name: z.string().trim().max(IMAGE_LIMITS.name).default(""), size: z.enum(IMAGE_SIZES).default(IMAGE_SIZE_DEFAULT), newRow: z.boolean().optional(), width: z.number().int().min(1).max(10_000), height: z.number().int().min(1).max(10_000) })).optional(),
});

const contentSectionsSchema = z
  .array(z.discriminatedUnion("kind", [tableSectionSchema, textSectionSchema]))
  .max(SECTION_LIMITS.sections, `A document can have up to ${SECTION_LIMITS.sections} sections`)
  .refine((sections) => imageCount(sections.map((section) => (section.kind === "text" ? section : {}))) <= IMAGE_LIMITS.perDocument, `A document can have up to ${IMAGE_LIMITS.perDocument} images`)
  .default([]);

const documentTermsSectionsSchema = z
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
function serializeSections(sections: unknown[] | null | undefined): string | null {
  return sections && sections.length ? JSON.stringify(sections) : null;
}

/** Sections worth printing: hidden and empty ones are left out, and so are a table's blank rows. */
export function printableContentSections(sections: ContentSection[]): ContentSection[] {
  return sections
    .map((section) => (section.kind === "table" ? { ...section, rows: section.rows.filter((row) => row.cells.some((cell) => cell.trim())) } : section))
    .filter((section) => {
    if (!section.showOnPdf) return false;
    if (section.kind === "text") return Boolean(section.title.trim()) || !isRichDocEmpty(section.body) || Boolean(section.images?.length);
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
function documentTermsText(data: { termsSections?: unknown; terms?: string | null }): string | null {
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

/** The cells of a table section as a table inside formatted text: same text, widths, alignment, numbering and total. */
function tableSectionToRichTable(section: TableSection): RichTable {
  const cell = (type: RichTableCell["type"], text: string, index: number): RichTableCell => {
    const column = section.columns[index];
    const content = text.split("\n").flatMap((line, at): RichInline[] => [...(at ? [{ type: "hardBreak" as const }] : []), ...(line ? [{ type: "text" as const, text: line }] : [])]);
    return {
      type,
      attrs: { ...(column.width === null ? {} : { colwidth: [Math.round(column.width * 10)] }), ...(column.align === "left" ? {} : { align: column.align }) },
      content: [content.length ? { type: "paragraph", content } : { type: "paragraph" }],
    };
  };
  const named = section.columns.some((column) => column.label.trim());
  return {
    type: "table",
    attrs: { ...(section.numberRows ? { numberRows: true } : {}), ...(section.totalRow ? { totalRow: true } : {}) },
    content: [
      ...(named ? [{ type: "tableRow" as const, content: section.columns.map((column, index) => cell("tableHeader", column.label, index)) }] : []),
      ...section.rows.map((row) => ({ type: "tableRow" as const, content: section.columns.map((_, index) => cell("tableCell", row.cells[index] ?? "", index)) })),
    ],
  };
}

/**
 * Sections for the form, where a table is part of a text: each table section
 * (made before texts could hold tables) becomes a text holding that table.
 */
export function tablesAsFormattedText(sections: ContentSection[]): TextSection[] {
  return sections.map((section): TextSection =>
    section.kind === "text"
      ? section
      : { id: section.id, kind: "text", placement: section.placement, title: section.title, body: sanitizeRichDoc({ type: "doc", content: [tableSectionToRichTable(section)] }), showAsTable: false, numberRows: false, showOnPdf: section.showOnPdf },
  );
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

/**
 * Formatted text printed on documents (section text, terms, line
 * descriptions): paragraphs, headings, lists and tables, with bold, italic,
 * underline, strikethrough, a few text colours and highlights. Stored as
 * editor JSON, never as HTML, so the same value draws on the PDF and on screen
 * without any markup being trusted.
 */
import { resolveColumnWidths, tableTotalRow, TOTAL_LABEL, type TableGrid } from "./table-layout";

/** Text colours. Red is the default and is stored without a colour. */
export const TEXT_COLORS = ["red", "blue", "green", "orange", "grey"] as const;
export type TextColor = (typeof TEXT_COLORS)[number];
/** As printed; the editor has its own shades in the dark theme (globals.css). */
export const TEXT_COLOR_HEX: Record<TextColor, string> = { red: "#dc2626", blue: "#1d4ed8", green: "#15803d", orange: "#c2410c", grey: "#6b7280" };

/** Highlights behind text and the fill of table cells. Yellow is the default highlight and is stored without a colour. */
export const FILL_COLORS = ["yellow", "green", "blue", "pink", "grey"] as const;
export type FillColor = (typeof FILL_COLORS)[number];
export const FILL_COLOR_HEX: Record<FillColor, string> = { yellow: "#fef08a", green: "#bbf7d0", blue: "#bfdbfe", pink: "#fbcfe8", grey: "#e5e7eb" };

type RichMark =
  | { type: "bold" | "italic" | "underline" | "strike" }
  | { type: "accent"; attrs?: { color: TextColor } }
  | { type: "highlight"; attrs?: { color: FillColor } };
type RichText = { type: "text"; text: string; marks?: RichMark[] };
type RichHardBreak = { type: "hardBreak" };
export type RichInline = RichText | RichHardBreak;

/** Left is the default and is not stored. */
export const BLOCK_ALIGNS = ["center", "right", "justify"] as const;
export type BlockAlign = (typeof BLOCK_ALIGNS)[number];
export const MAX_INDENT = 6;
export type BlockFormat = { textAlign?: BlockAlign; indent?: number };

export type RichParagraph = { type: "paragraph"; attrs?: BlockFormat; content?: RichInline[] };
export type HeadingLevel = 1 | 2 | 3;
type RichHeading = { type: "heading"; attrs: BlockFormat & { level: HeadingLevel }; content?: RichInline[] };
type RichListItem = { type: "listItem"; content: RichBlock[] };

/** Bullet shapes: round (the default), arrow (➢), square (▪) and dash (–). */
export const BULLET_STYLES = ["disc", "arrow", "square", "dash"] as const;
export type BulletStyle = (typeof BULLET_STYLES)[number];
export const BULLET_STYLE_LABELS: Record<BulletStyle, string> = { disc: "Round bullets", arrow: "Arrow bullets", square: "Square bullets", dash: "Dash bullets" };
/** The character for each bullet in plain text and on screen. */
export const BULLET_GLYPHS: Record<BulletStyle, string> = { disc: "•", arrow: "➢", square: "▪", dash: "–" };

/** Numbering of a numbered list: 1. (the default, not stored), a. A. i. I. — the values of HTML's `<ol type>`. */
export const NUMBER_STYLES = ["1", "a", "A", "i", "I"] as const;
export type NumberStyle = (typeof NUMBER_STYLES)[number];
/** The same in CSS: a stylesheet cannot tell `type="a"` from `type="A"`. */
export const NUMBER_STYLE_CSS: Record<NumberStyle, string> = { "1": "decimal", a: "lower-alpha", A: "upper-alpha", i: "lower-roman", I: "upper-roman" };

export type RichList = {
  type: "bulletList" | "orderedList";
  attrs?: { bulletStyle?: BulletStyle; type?: NumberStyle; start?: number };
  content: RichListItem[];
};

export type CellAlign = "left" | "center" | "right";
export type RichTableCell = {
  type: "tableCell" | "tableHeader";
  /** `colwidth`: the width of each column the cell covers, in tenths of a percent of the table. */
  attrs?: { colspan?: number; rowspan?: number; colwidth?: number[]; align?: CellAlign; background?: FillColor };
  content: RichBlock[];
};
/** A row whose cells were all merged into the row above has none of its own (in the editor: no `content`). */
type RichTableRow = { type: "tableRow"; content?: RichTableCell[] };
export type RichTable = { type: "table"; attrs?: { numberRows?: true; totalRow?: true }; content: RichTableRow[] };

/** What a list item or a table cell can hold. */
export type RichBlock = RichParagraph | RichHeading | RichList;
/** What a text can hold: tables stand on their own, never inside a list or another table. */
export type RichTopBlock = RichBlock | RichTable;
export type RichDoc = { type: "doc"; content: RichTopBlock[] };

/** Rows without the heading. */
export const RICH_TABLE_LIMITS = { rows: 200, columns: 12 } as const;
/** Longest formatted text; one that is longer is refused when it is saved, not cut. */
export const RICH_TEXT_MAX = 400_000;
/** Beyond this a value is damaged, not written by anyone. */
const HARD_LIMIT = 1_000_000;
/** How deep lists go, one inside the other: the editor stops there too. */
export const MAX_LIST_DEPTH = 10;

export const isList = (block: RichTopBlock): block is RichList => block.type === "bulletList" || block.type === "orderedList";

export function bulletStyleOf(list: RichList): BulletStyle {
  const style = list.attrs?.bulletStyle;
  return style && (BULLET_STYLES as readonly string[]).includes(style) ? style : "disc";
}

const ROMAN: [number, string][] = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];

/** The marker of a list's item: its bullet, or its number in the list's own style. */
export function listMarker(list: RichList, index: number): string {
  if (list.type === "bulletList") return BULLET_GLYPHS[bulletStyleOf(list)];
  const number = (list.attrs?.start ?? 1) + index;
  const style = list.attrs?.type ?? "1";
  let marker = String(number);
  if (style.toLowerCase() === "a") {
    marker = "";
    for (let rest = number; rest > 0; rest = Math.floor((rest - 1) / 26)) marker = String.fromCharCode(97 + ((rest - 1) % 26)) + marker;
  } else if (style.toLowerCase() === "i" && number < 4000) {
    marker = "";
    let rest = number;
    for (const [value, letters] of ROMAN) for (; rest >= value; rest -= value) marker += letters;
  }
  return `${style === "A" || style === "I" ? marker.toUpperCase() : marker}.`;
}

// ---------------------------------------------------------------------------
// Reading a value: only what the documents can draw is kept

type Budget = { chars: number };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function oneOf<T extends string>(values: readonly T[], value: unknown): T | undefined {
  return values.find((candidate) => candidate === value);
}

function whole(value: unknown, min: number, max: number): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : undefined;
}

/** The attributes that are set, or nothing: a block without formatting is stored without `attrs`. */
function withAttrs<T extends Record<string, unknown>>(attrs: T): { attrs?: { [K in keyof T]?: Exclude<T[K], undefined> } } {
  const set = Object.fromEntries(Object.entries(attrs).filter(([, value]) => value !== undefined));
  return Object.keys(set).length ? { attrs: set as never } : {};
}

function cleanMark(mark: unknown): RichMark | null {
  if (!isObject(mark)) return null;
  const plain = oneOf(["bold", "italic", "underline", "strike"] as const, mark.type);
  if (plain) return { type: plain };
  const color = isObject(mark.attrs) ? mark.attrs.color : undefined;
  if (mark.type === "accent") {
    const own = oneOf(TEXT_COLORS, color);
    return own && own !== "red" ? { type: "accent", attrs: { color: own } } : { type: "accent" };
  }
  if (mark.type === "highlight") {
    const own = oneOf(FILL_COLORS, color);
    return own && own !== "yellow" ? { type: "highlight", attrs: { color: own } } : { type: "highlight" };
  }
  return null;
}

function cleanInline(node: unknown, budget: Budget): RichInline | null {
  if (!isObject(node)) return null;
  if (node.type === "hardBreak") return { type: "hardBreak" };
  if (node.type !== "text" || typeof node.text !== "string" || !node.text) return null;
  const text = node.text.slice(0, Math.max(0, budget.chars));
  budget.chars -= text.length;
  if (!text) return null;
  const marks = Array.isArray(node.marks) ? node.marks.map(cleanMark).filter((mark): mark is RichMark => mark !== null) : [];
  return marks.length ? { type: "text", text, marks } : { type: "text", text };
}

function cleanContent(node: Record<string, unknown>, budget: Budget): { content?: RichInline[] } {
  const content = Array.isArray(node.content) ? node.content.map((child) => cleanInline(child, budget)).filter((child): child is RichInline => child !== null) : [];
  return content.length ? { content } : {};
}

function cleanList(node: Record<string, unknown>, type: RichList["type"], depth: number, budget: Budget): RichList | null {
  const content = (Array.isArray(node.content) ? node.content : [])
    .filter((item) => isObject(item) && item.type === "listItem")
    .map((item) => ({ type: "listItem" as const, content: cleanBlocks((item as { content?: unknown }).content, depth + 1, budget) }))
    .filter((item) => item.content.length > 0);
  if (!content.length) return null;
  const attrs = isObject(node.attrs) ? node.attrs : {};
  // The defaults (round bullets, 1. from 1) are not stored.
  const bulletStyle = oneOf(BULLET_STYLES, attrs.bulletStyle);
  const numbering = oneOf(NUMBER_STYLES, attrs.type);
  return type === "bulletList"
    ? { type, ...withAttrs({ bulletStyle: bulletStyle === "disc" ? undefined : bulletStyle }), content }
    : { type, ...withAttrs({ type: numbering === "1" ? undefined : numbering, start: whole(attrs.start, 2, 9_999) }), content };
}

function cleanBlocks(nodes: unknown, depth: number, budget: Budget): RichBlock[] {
  if (!Array.isArray(nodes) || depth > MAX_LIST_DEPTH) return [];
  const blocks: RichBlock[] = [];
  for (const node of nodes) {
    if (!isObject(node)) continue;
    const attrs = isObject(node.attrs) ? node.attrs : {};
    const format = { textAlign: oneOf(BLOCK_ALIGNS, attrs.textAlign), indent: whole(attrs.indent, 1, MAX_INDENT) };
    if (node.type === "paragraph") {
      blocks.push({ type: "paragraph", ...withAttrs(format), ...cleanContent(node, budget) });
    } else if (node.type === "heading") {
      const level = Math.min(3, whole(attrs.level, 1, 6) ?? 2) as HeadingLevel;
      blocks.push({ type: "heading", attrs: { level, ...withAttrs(format).attrs }, ...cleanContent(node, budget) });
    } else if (node.type === "bulletList" || node.type === "orderedList") {
      const list = cleanList(node, node.type, depth, budget);
      if (list) blocks.push(list);
    }
  }
  return blocks;
}

function cleanCell(cell: Record<string, unknown>, budget: Budget): RichTableCell {
  const attrs = isObject(cell.attrs) ? cell.attrs : {};
  const colspan = whole(attrs.colspan, 2, 100);
  const widths = Array.isArray(attrs.colwidth) && attrs.colwidth.length === (colspan ?? 1) ? attrs.colwidth.map((width) => whole(width, 1, 1_000) ?? 0) : [];
  const content = cleanBlocks(cell.content, 0, budget);
  return {
    type: cell.type === "tableHeader" ? "tableHeader" : "tableCell",
    ...withAttrs({
      colspan,
      rowspan: whole(attrs.rowspan, 2, 1_000),
      colwidth: widths.some((width) => width > 0) ? widths : undefined,
      align: oneOf(["left", "center", "right"] as const, attrs.align),
      background: oneOf(FILL_COLORS, attrs.background),
    }),
    // A cell always holds a paragraph to type in.
    content: content.length ? content : [{ type: "paragraph" }],
  };
}

function cleanTable(node: Record<string, unknown>, budget: Budget): RichTable | null {
  const rows = (Array.isArray(node.content) ? node.content : [])
    .filter((row): row is Record<string, unknown> => isObject(row) && row.type === "tableRow")
    .map((row) => ({
      type: "tableRow" as const,
      content: (Array.isArray(row.content) ? row.content : [])
        .filter((cell): cell is Record<string, unknown> => isObject(cell) && (cell.type === "tableCell" || cell.type === "tableHeader"))
        .map((cell) => cleanCell(cell, budget)),
    }));
  if (!rows.some((row) => row.content.length)) return null;
  const attrs = isObject(node.attrs) ? node.attrs : {};
  return { type: "table", ...withAttrs({ numberRows: attrs.numberRows === true ? (true as const) : undefined, totalRow: attrs.totalRow === true ? (true as const) : undefined }), content: rows };
}

const isBlankParagraph = (block: RichTopBlock | undefined) => block?.type === "paragraph" && !block.content?.length;

/** Keeps only what the documents can draw; anything else is dropped. */
export function sanitizeRichDoc(value: unknown): RichDoc | null {
  let input = value;
  if (typeof input === "string") {
    try {
      input = JSON.parse(input);
    } catch {
      return null;
    }
  }
  if (!isObject(input) || input.type !== "doc" || !Array.isArray(input.content)) return null;
  const budget: Budget = { chars: HARD_LIMIT };
  const content = input.content.flatMap((node): RichTopBlock[] => {
    if (!isObject(node) || node.type !== "table") return cleanBlocks([node], 0, budget);
    const table = cleanTable(node, budget);
    return table ? [table] : [];
  });
  // The editor keeps an empty line after a last table to type in: it is not part of the text.
  while (isBlankParagraph(content.at(-1)) && content.slice(0, -1).findLast((block) => !isBlankParagraph(block))?.type === "table") content.pop();
  const doc: RichDoc = { type: "doc", content };
  // A table still to be filled in is kept; it does not print (isRichDocEmpty).
  return isRichDocEmpty(doc) && !content.some((block) => block.type === "table") ? null : doc;
}

/** What is wrong with a formatted text that is too large to store or print, or null. */
export function richDocProblem(doc: RichDoc | null | undefined): string | null {
  if (!doc) return null;
  for (const block of doc.content) {
    if (block.type !== "table") continue;
    const { rows, columns } = richTableGrid(block);
    if (rows.length > RICH_TABLE_LIMITS.rows) return `A table can have up to ${RICH_TABLE_LIMITS.rows} rows`;
    if (columns.length > RICH_TABLE_LIMITS.columns) return `A table can have up to ${RICH_TABLE_LIMITS.columns} columns`;
  }
  return richDocToPlainText(doc).length > RICH_TEXT_MAX ? "The text is too long" : null;
}

// ---------------------------------------------------------------------------
// Plain text

function inlineText(content: RichInline[] | undefined): string {
  return (content ?? []).map((node) => (node.type === "text" ? node.text : "\n")).join("");
}

function blockLines(blocks: RichBlock[], indent: string, lines: string[]) {
  for (const block of blocks) {
    if (block.type === "paragraph" || block.type === "heading") {
      lines.push(indent + inlineText(block.content));
      continue;
    }
    block.content.forEach((item, index) => {
      const start = lines.length;
      blockLines(item.content, `${indent}   `, lines);
      if (lines.length > start) lines[start] = `${indent}${listMarker(block, index)} ${lines[start].trimStart()}`;
    });
  }
}

function cellText(cell: RichTableCell): string {
  const lines: string[] = [];
  blockLines(cell.content, "", lines);
  return lines.join("\n").trim();
}

const hasText = (blocks: RichBlock[]): boolean =>
  blocks.some((block) => (block.type === "paragraph" || block.type === "heading" ? inlineText(block.content).trim() !== "" : block.content.some((item) => hasText(item.content))));

export function isRichDocEmpty(doc: RichDoc | null | undefined): boolean {
  if (!doc) return true;
  return !doc.content.some((block) => (block.type === "table" ? block.content.some((row) => row.content?.some((cell) => hasText(cell.content))) : hasText([block])));
}

/** The first non-empty line, for one-line previews. */
export function richDocFirstLine(doc: RichDoc | null | undefined): string {
  return richDocToPlainText(doc).split("\n").find((line) => line.trim()) ?? "";
}

/** Plain text with "•" (or ➢ ▪ –) / "1." list markers and "a | b" table rows, e.g. for e-invoices and emails. */
export function richDocToPlainText(doc: RichDoc | null | undefined): string {
  if (!doc) return "";
  const lines: string[] = [];
  for (const block of doc.content) {
    if (block.type !== "table") {
      blockLines([block], "", lines);
      continue;
    }
    const table = printedTable(block);
    if (!table) continue;
    const { header, total, ...grid } = richTablePrint(table);
    const line = (cells: string[]) => cells.map((cell) => cell.replace(/\s*\n\s*/g, ", ")).join(" | ");
    if (header) lines.push(line(grid.numberRows ? ["#", ...header] : header));
    grid.rows.forEach((row, index) => lines.push(line(grid.numberRows ? [String(index + 1), ...row.cells] : row.cells)));
    if (total) lines.push(line(grid.numberRows ? [total.label === "number" ? TOTAL_LABEL : "", ...total.cells] : total.cells));
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

const BULLET = /^\s*(?:[-–*•●▪■➢➤>]|\d+[.)])\s+/;

function bulletStyleOfLine(line: string): BulletStyle {
  const marker = line.trimStart()[0];
  if (marker === "➢" || marker === "➤" || marker === ">") return "arrow";
  if (marker === "▪" || marker === "■") return "square";
  // A typed "-" is an ordinary bullet; "–" is what a dash list is written as.
  if (marker === "–") return "dash";
  return "disc";
}

/** Turns plain text into formatted text: lines starting with "•", "-", "➢", "▪", "–" or "1." become a bullet list in that style. */
export function plainTextToRichDoc(text: string | null | undefined): RichDoc | null {
  const source = (text ?? "").replace(/\r\n?/g, "\n").trim();
  if (!source) return null;
  const blocks: RichBlock[] = [];
  let list: RichList | null = null;
  for (const raw of source.split("\n")) {
    const isItem = BULLET.test(raw);
    const line = raw.replace(BULLET, "").trimEnd();
    if (isItem) {
      const style = bulletStyleOfLine(raw);
      if (!list || bulletStyleOf(list) !== style) {
        list = style === "disc" ? { type: "bulletList", content: [] } : { type: "bulletList", attrs: { bulletStyle: style }, content: [] };
        blocks.push(list);
      }
      list.content.push({ type: "listItem", content: [{ type: "paragraph", content: line ? [{ type: "text", text: line }] : undefined }] });
      continue;
    }
    list = null;
    blocks.push(line.trim() ? { type: "paragraph", content: [{ type: "text", text: line }] } : { type: "paragraph" });
  }
  return sanitizeRichDoc({ type: "doc", content: blocks });
}

// ---------------------------------------------------------------------------
// Tables

/** A formatted table as plain columns and rows (merged cells: the text in the first, the others empty). */
export function richTableGrid(table: RichTable): TableGrid & { headerRows: number; aligns: (CellAlign | undefined)[] } {
  const covered: number[] = [];
  const widths: number[] = [];
  const aligns: (CellAlign | undefined)[] = [];
  const read = table.content.map(({ content: own = [] }) => {
    const cells: string[] = [];
    let column = 0;
    for (const cell of own) {
      while (covered[column] > 0) column += 1;
      const span = cell.attrs?.colspan ?? 1;
      cells[column] = cellText(cell);
      if (span === 1) aligns[column] = cell.attrs?.align;
      for (let offset = 0; offset < span; offset += 1) {
        covered[column + offset] = cell.attrs?.rowspan ?? 1;
        widths[column + offset] ||= cell.attrs?.colwidth?.[offset] ?? 0;
      }
      column += span;
    }
    for (let index = 0; index < covered.length; index += 1) covered[index] = Math.max(0, (covered[index] ?? 0) - 1);
    return { cells, header: own.length > 0 && own.every((cell) => cell.type === "tableHeader") };
  });
  const count = covered.length;
  const full = (cells: string[]) => Array.from({ length: count }, (_, index) => cells[index] ?? "");
  const firstBody = read.findIndex((row) => !row.header);
  const headerRows = firstBody < 0 ? read.length : firstBody;
  const labels = full(read[headerRows - 1]?.cells ?? []);
  return {
    columns: Array.from({ length: count }, (_, index) => ({ label: labels[index], width: widths[index] ? widths[index] / 10 : null })),
    rows: read.slice(headerRows).map((row) => ({ cells: full(row.cells) })),
    numberRows: table.attrs?.numberRows === true,
    headerRows,
    aligns: Array.from({ length: count }, (_, index) => aligns[index]),
  };
}

/** A table as it prints: blank rows left out (but not from under a merged cell). Null while nothing is filled in. */
export function printedTable(table: RichTable): RichTable | null {
  const isBlank = (row: RichTableRow) => !(row.content ?? []).some((cell) => hasText(cell.content));
  if (table.content.every(isBlank)) return null;
  if (table.content.some((row) => row.content?.some((cell) => cell.attrs?.rowspan))) return table;
  const { headerRows } = richTableGrid(table);
  return { ...table, content: table.content.filter((row, index) => index < headerRows || !isBlank(row)) };
}

/** The parts of a text shown as one table ("Show as table"): each run of text is a row of its own, its tables stand between them. Blank lines at the edges and tables with nothing in them are left out. */
export function framedParts(doc: RichDoc | null | undefined): (RichBlock[] | RichTable)[] {
  const parts: (RichBlock[] | RichTable)[] = [];
  let run: RichBlock[] = [];
  const endRun = () => {
    while (isBlankParagraph(run[0])) run.shift();
    while (isBlankParagraph(run.at(-1))) run.pop();
    if (run.length) parts.push(run);
    run = [];
  };
  for (const block of doc?.content ?? []) {
    if (block.type !== "table") run.push(block);
    else if (printedTable(block)) {
      endRun();
      parts.push(block);
    }
  }
  endRun();
  return parts;
}

/** A table's column widths (percent) and, when it has one, its total row: what the editor draws around the cells and the PDF prints. */
export function richTablePrint(table: RichTable) {
  const { headerRows, aligns, ...grid } = richTableGrid(table);
  const total = table.attrs?.totalRow ? tableTotalRow(grid) : null;
  return {
    ...grid,
    headerRows,
    aligns,
    header: headerRows ? grid.columns.map((column) => column.label) : null,
    widths: resolveColumnWidths(grid),
    total: total && { label: total.label, cells: total.cells.map((cell, index) => (index === total.label ? TOTAL_LABEL : cell)) },
  };
}

// ---------------------------------------------------------------------------
// Line descriptions: a formatted text beside the plain description. The plain
// text stays what everything else reads (search, matching, e-invoices, CSV);
// the formatted one counts only while it says the same.

function lineBlocks(blocks: RichTopBlock[]): RichBlock[] {
  return blocks.flatMap((block): RichBlock[] => {
    if (block.type === "table") return block.content.map((row) => ({ type: "paragraph", content: [{ type: "text", text: (row.content ?? []).map(cellText).join(" ") || " " }] }));
    if (isList(block)) return [{ ...block, content: block.content.map((item) => ({ ...item, content: lineBlocks(item.content) })) }];
    return [{ type: "paragraph", ...(block.attrs?.indent ? { attrs: { indent: block.attrs.indent } } : {}), ...(block.content ? { content: block.content } : {}) }];
  });
}

const isFormatted = (block: RichBlock): boolean =>
  block.type !== "paragraph" || Boolean(block.attrs) || (block.content ?? []).some((node) => node.type === "text" && Boolean(node.marks?.length));

/** A line description's formatted text: lists, indents and marks only. Null when it has no formatting (the plain text says it all). */
export function sanitizeLineRichDoc(value: unknown): RichDoc | null {
  const doc = sanitizeRichDoc(value);
  if (!doc) return null;
  const content = lineBlocks(doc.content);
  return content.some(isFormatted) ? sanitizeRichDoc({ type: "doc", content }) : null;
}

/** The formatted text of a description, or null when it has none or no longer says the same as the plain text (an item picked, a cell pasted). */
export function matchingLineRichDoc(rich: unknown, description: string | null | undefined): RichDoc | null {
  const doc = sanitizeLineRichDoc(rich);
  return doc && richDocToPlainText(doc) === (description ?? "").trim() ? doc : null;
}

/** Plain text as paragraphs, line by line, exactly as typed: where a description starts being formatted. */
export function linesToRichDoc(text: string): RichDoc {
  return { type: "doc", content: text.replace(/\r\n?/g, "\n").split("\n").map((line) => (line ? { type: "paragraph", content: [{ type: "text", text: line }] } : { type: "paragraph" })) };
}

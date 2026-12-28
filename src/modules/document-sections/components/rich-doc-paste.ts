"use client";

import { Fragment, Slice, type Schema } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { canSplit } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";
import { parsePastedGrid } from "../sections";

/** The page's own styles stay with it: Excel says what is bold or centred with classes. */
const withStyles = (doc: Document) => Array.from(doc.head.querySelectorAll("style")).map((style) => style.outerHTML).join("") + doc.body.innerHTML;

/**
 * Word's bullet characters (from Wingdings/Symbol): Ø (➢) and arrows → arrow,
 * § (▪) and squares → square, dashes → dash; anything else is round.
 */
function wordBulletStyle(marker: string): string {
  if (/^[Ø\uf0d8➢➤>]$/.test(marker)) return "arrow";
  if (/^[§\uf0a7▪■]$/.test(marker)) return "square";
  if (/^[-–—]$/.test(marker)) return "dash";
  return "";
}

const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10, l: 50 };
const romanValue = (text: string) => Array.from(text).reduce((sum, char, at) => sum + (ROMAN[char] < (ROMAN[text[at + 1]] ?? 0) ? -1 : 1) * ROMAN[char], 0);

/** How a typed number counts ("a", "A", "i", "I", or plain) and which one it is; null for a bullet. `format`: what Word's own list style says. */
function wordNumber(marker: string, format: string | undefined): { type: string; value: number } | null {
  // "1.", "a)", "(iv)", "2.3": the last part is the item's own.
  const own = (/^\(?(?:[0-9a-z]{1,5}\.)*([0-9a-z]{1,5})[.)]$/i.exec(marker) ?? /^(?:\d+\.)+(\d+)$/.exec(marker))?.[1];
  if (!own || format === "bullet") return null;
  if (/^\d+$/.test(own)) return { type: "", value: Number(own) };
  const lower = own.toLowerCase();
  const roman = /^[ivxl]+$/.test(lower) && (format ? format.startsWith("roman") : lower === "i" || lower.length > 1);
  const type = roman ? "i" : "a";
  return { type: own === lower ? type : type.toUpperCase(), value: roman ? romanValue(lower) : lower.charCodeAt(0) - 96 + 26 * (lower.length - 1) };
}

/**
 * Word pastes list items as paragraphs with a typed "·" or "1." and tab
 * spacing (marked mso-list, with their level). Turn runs of them into real
 * lists, one inside the other as in Word, so they print as lists. A number
 * Word goes on counting with is kept, and a further paragraph of an item
 * stays with it.
 */
export function wordListsToHtml(html: string): string {
  if (!/mso-list|MsoListParagraph/i.test(html) || typeof DOMParser === "undefined") return html;
  const formats = new Map(Array.from(html.matchAll(/@list\s+(l\d+:level\d+)[^{]*\{[^}]*?mso-level-number-format:\s*([a-z-]+)/gi), ([, level, format]) => [level, format]));
  const doc = new DOMParser().parseFromString(html, "text/html");
  /** The lists the last item is in, outermost first, and the number each would go on with. */
  let open: { level: number; list: HTMLElement; kind: string; next: number }[] = [];
  for (const element of Array.from(doc.body.querySelectorAll("p"))) {
    const css = element.getAttribute("style") ?? "";
    const [, of, level] = /mso-list:\s*(l\d+)\s+level(\d+)/i.exec(css) ?? [];
    const markerSpan = Array.from(element.querySelectorAll("span")).find((span) => /mso-list:\s*ignore/i.test(span.getAttribute("style") ?? ""));
    if (open.length && element.previousElementSibling !== open[0].list) open = [];
    if (!of && !markerSpan) {
      if (!/MsoListParagraph/i.test(element.className) || !open.length) {
        open = [];
        continue;
      }
      // No marker: another paragraph of the item it is indented like (36 pt for each level).
      const depth = Math.max(1, Math.round((parseFloat(/margin-left:\s*([\d.]+)pt/i.exec(css)?.[1] ?? "") || 36) / 36));
      while (open.length > 1 && open[open.length - 1].level > depth) open.pop();
      if (element.textContent?.trim()) open[open.length - 1].list.lastElementChild!.append(element);
      else element.remove();
      continue;
    }
    const marker = (markerSpan?.textContent ?? "").replace(/\s|\u00a0/g, "");
    markerSpan?.remove();
    const depth = Number(level ?? 1);
    const number = wordNumber(marker, formats.get(`${of}:level${depth}`));
    const kind = number ? `ol${number.type}` : `ul${wordBulletStyle(marker)}`;
    const goesOn = (at: (typeof open)[number]) => at.level < depth || (at.level === depth && at.kind === kind && (!number || at.next === number.value));
    while (open.length && !goesOn(open[open.length - 1])) open.pop();
    let last = open[open.length - 1];
    if (!last || last.level < depth) {
      const list = doc.createElement(kind.slice(0, 2));
      if (number?.type) list.setAttribute("type", number.type);
      if (number && number.value > 1) list.setAttribute("start", String(number.value));
      if (!number && kind.length > 2) list.setAttribute("data-bullet-style", kind.slice(2));
      if (last) last.list.lastElementChild!.append(list);
      else element.before(list);
      last = { level: depth, list, kind, next: 0 };
      open.push(last);
    }
    last.next = (number?.value ?? 0) + 1;
    const item = doc.createElement("li");
    const paragraph = doc.createElement("p");
    paragraph.innerHTML = element.innerHTML.replace(/^(\s|&nbsp;|\u00a0)+/, "");
    item.append(paragraph);
    last.list.append(item);
    element.remove();
  }
  return withStyles(doc);
}

/** Merged cells become plain ones: pasting them over cells of another table would break it (ueberdosis/tiptap#7949). */
function splitMergedCells(doc: Document, table: HTMLTableElement) {
  const rows = Array.from(table.rows);
  const grid: (HTMLTableCellElement | undefined)[][] = rows.map(() => []);
  rows.forEach((row, top) => {
    let left = 0;
    for (const cell of Array.from(row.cells)) {
      while (grid[top][left]) left += 1;
      const { colSpan, rowSpan } = cell;
      for (let y = 0; y < rowSpan && top + y < rows.length; y += 1) {
        for (let x = 0; x < colSpan; x += 1) grid[top + y][left + x] = x || y ? doc.createElement("td") : cell;
      }
      left += colSpan;
    }
  });
  rows.forEach((row, top) => row.replaceChildren(...Array.from(grid[top], (cell) => cell ?? doc.createElement("td"))));
  for (const cell of Array.from(table.querySelectorAll("td, th"))) {
    cell.removeAttribute("colspan");
    cell.removeAttribute("rowspan");
  }
}

/** The widths Excel or Word gives the columns, as shares of the table (tenths of a percent; rich-doc-extensions.ts reads them). */
function keepColumnWidths(table: HTMLTableElement) {
  const size = (element: Element) => {
    const width = element.getAttribute("width") ?? "";
    return /^\d+(\.\d+)?$/.test(width) ? Number(width) : 0;
  };
  const plain = Array.from(table.rows).find((row) => Array.from(row.cells).every((cell) => cell.colSpan === 1));
  const columns = Array.from(table.querySelectorAll("col")).flatMap((column) => Array<number>(Number(column.getAttribute("span")) || 1).fill(size(column)));
  const widths = columns.some(Boolean) ? columns : Array.from(plain?.cells ?? [], size);
  if (!widths.length || widths.some((width) => !width)) return;
  const total = widths.reduce((sum, width) => sum + width, 0);
  for (const row of Array.from(table.rows)) {
    if (row.cells.length !== widths.length) continue;
    Array.from(row.cells).forEach((cell, index) => cell.setAttribute("data-widths", String(Math.max(1, Math.round((widths[index] / total) * 1_000)))));
  }
}

/** Makes pasted tables fit the text: into a cell they go cell by cell, or as lines when they come with other text. */
export function pastedTables(html: string, inTable: boolean): string {
  if (!/<table/i.test(html) || typeof DOMParser === "undefined") return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const tables = Array.from(doc.body.querySelectorAll("table"));
  const alone = tables.length === 1 && (doc.body.textContent ?? "").trim() === (tables[0].textContent ?? "").trim();
  for (const table of tables) {
    const rows = Array.from(table.rows);
    if (inTable && !alone) {
      table.replaceWith(...rows.map((row) => {
        const line = doc.createElement("p");
        line.textContent = Array.from(row.cells, (cell) => cell.textContent?.trim()).filter(Boolean).join(" ");
        return line;
      }));
    } else if (rows.length === 1 && rows[0].cells.length === 1) {
      // One cell copied from Excel is just its text.
      table.replaceWith(...Array.from(rows[0].cells[0].childNodes));
    } else if (inTable) {
      splitMergedCells(doc, table);
    } else {
      keepColumnWidths(table);
    }
  }
  return withStyles(doc);
}

/** Tab-separated text (cells copied as plain text) as a table; null when it is ordinary text. */
export function pastedCells(schema: Schema, text: string, inTable: boolean): Slice | null {
  const grid = parsePastedGrid(text);
  if (!grid.every((row) => row.length > 1) || (grid.length < 2 && !inTable)) return null;
  const { table, tableRow, tableCell, paragraph } = schema.nodes;
  const width = Math.max(...grid.map((row) => row.length));
  const rows = grid.map((row) => tableRow.create(null, Array.from({ length: width }, (_, index) => tableCell.create(null, paragraph.create(null, row[index] ? schema.text(row[index].replace(/\s*\n\s*/g, " ")) : null)))));
  return new Slice(Fragment.from(table.create(null, rows)), 0, 0);
}

/**
 * A list pasted into a line that has text starts on a line of its own: left
 * to the editor, its first item would join the text and lose its bullet.
 * Called before the paste itself, which then goes into the new line.
 */
export function makeRoomForList(view: EditorView, slice: Slice) {
  const type = slice.content.firstChild?.type.name;
  if (type !== "bulletList" && type !== "orderedList") return;
  const tr = view.state.tr.deleteSelection();
  const { $from } = tr.selection;
  if (!$from.parent.isTextblock || !$from.parent.content.size) return;
  // In a list the new line is an item of it.
  const depth = $from.depth > 1 && $from.node(-1).type.name === "listItem" ? 2 : 1;
  const atStart = $from.parentOffset === 0;
  const atEnd = $from.parentOffset === $from.parent.content.size;
  if (!canSplit(tr.doc, $from.pos, depth)) return;
  tr.split($from.pos, depth);
  const next = $from.pos + 2 * depth;
  if (!atStart && !atEnd) tr.split(next, depth);
  tr.setSelection(TextSelection.create(tr.doc, atStart ? $from.pos : next));
  view.dispatch(tr);
}

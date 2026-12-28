"use client";

import { Extension, Mark, Node, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { BulletList, OrderedList } from "@tiptap/extension-list";
import { Table, TableCell, TableHeader, TableRow, createTable } from "@tiptap/extension-table";
import { CellSelection, TableMap, addColumn as insertColumn, addRow as insertTableRow, isInTable, moveTableColumn, moveTableRow, selectedRect, type TableRect } from "@tiptap/pm/tables";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, Selection, type Transaction } from "@tiptap/pm/state";
import type { EditorView, ViewMutationRecord } from "@tiptap/pm/view";
import { BLOCK_ALIGNS, FILL_COLORS, MAX_INDENT, MAX_LIST_DEPTH, NUMBER_STYLES, NUMBER_STYLE_CSS, TEXT_COLORS, richTablePrint, type BlockAlign, type CellAlign, type FillColor, type RichTable, type TextColor } from "../rich-text";

/**
 * What the formatted text editor can hold: the same blocks and marks as
 * rich-text.ts, which cleans every value and draws it on the PDF. The
 * commands here are what the toolbar and the table handles run.
 */

const attributeOf = <T extends string>(name: string, values: readonly T[]) => (element: HTMLElement) => values.find((value) => value === element.getAttribute(name)) ?? null;

/** Coloured text; without a colour it is red. */
const Accent = Mark.create({
  name: "accent",
  addAttributes: () => ({
    color: { default: null, parseHTML: attributeOf("data-accent", TEXT_COLORS), renderHTML: ({ color }) => ({ "data-accent": color && color !== "red" ? color : "" }) },
  }),
  parseHTML: () => [{ tag: "span[data-accent]" }],
  renderHTML: ({ HTMLAttributes }) => ["span", HTMLAttributes, 0],
});

/** Text with a colour behind it; without a colour it is yellow. */
const Highlight = Mark.create({
  name: "highlight",
  addAttributes: () => ({
    color: { default: null, parseHTML: attributeOf("data-fill", FILL_COLORS), renderHTML: ({ color }) => ({ "data-fill": color ?? "yellow" }) },
  }),
  parseHTML: () => [{ tag: "mark" }],
  renderHTML: ({ HTMLAttributes }) => ["mark", HTMLAttributes, 0],
});

/** A bullet list that keeps its bullet shape (round, arrow, square or dash). */
const StyledBulletList = BulletList.extend({
  addAttributes() {
    return {
      bulletStyle: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-bullet-style"),
        renderHTML: (attributes) => (attributes.bulletStyle ? { "data-bullet-style": attributes.bulletStyle } : {}),
      },
    };
  },
});

/** A numbered list in its own style (1. a. A. i. I.). */
const StyledOrderedList = OrderedList.extend({
  addAttributes() {
    const attributes = this.parent?.() ?? {};
    return {
      ...attributes,
      type: {
        ...attributes.type,
        renderHTML: ({ type }) => {
          const style = NUMBER_STYLES.find((value) => value === type);
          return style ? { type: style, style: `list-style-type:${NUMBER_STYLE_CSS[style]}` } : {};
        },
      },
    };
  },
});

/** Alignment and indent of paragraphs and headings. */
const BlockFormat = Extension.create({
  name: "blockFormat",
  addGlobalAttributes: () => [
    {
      types: ["paragraph", "heading"],
      attributes: {
        textAlign: {
          default: null,
          parseHTML: (element) => BLOCK_ALIGNS.find((value) => value === element.style.textAlign) ?? null,
          renderHTML: ({ textAlign }) => (textAlign ? { style: `text-align:${textAlign}` } : {}),
        },
        indent: {
          default: 0,
          parseHTML: (element) => Math.min(MAX_INDENT, Math.max(0, Number(element.getAttribute("data-indent")) || 0)),
          renderHTML: ({ indent }) => (indent ? { "data-indent": indent } : {}),
        },
      },
    },
  ],
  addKeyboardShortcuts() {
    return {
      // A list as deep as it goes keeps the key, so it does not jump to the next field.
      Tab: () => this.editor.isActive("listItem") && !canIndentList(this.editor),
      "Mod-]": () => changeIndent(this.editor, 1),
      "Mod-[": () => changeIndent(this.editor, -1),
      // At the start of an indented line Backspace takes the indent off before it joins the line above.
      Backspace: () => {
        const { empty, $from } = this.editor.state.selection;
        return empty && $from.parentOffset === 0 && $from.parent.attrs.indent > 0 ? changeIndent(this.editor, -1) : false;
      },
    };
  },
});

/** Tables stand between paragraphs: never inside a list or another table. */
const RichDocument = Node.create({ name: "doc", topNode: true, content: "(block | table)+" });

const fillAttribute = {
  background: { default: null, parseHTML: attributeOf("data-fill", FILL_COLORS), renderHTML: ({ background }: Record<string, unknown>) => (background ? { "data-fill": background } : {}) },
};
/** Widths are tenths of a percent of the table, so a table keeps its proportions on any screen and on the PDF. */
const widthAttribute = {
  colwidth: {
    default: null,
    parseHTML: (element: HTMLElement) => {
      const widths = (element.getAttribute("data-widths") ?? "").split(",").map(Number);
      return widths.length === (Number(element.getAttribute("colspan")) || 1) && widths.every((width) => width > 0) ? widths : null;
    },
    renderHTML: ({ colwidth }: Record<string, unknown>) => (colwidth ? { "data-widths": (colwidth as number[]).join(",") } : {}),
  },
};
const RichCell = TableCell.extend({ addAttributes() { return { ...this.parent?.(), ...widthAttribute, ...fillAttribute }; } });
const RichHeaderCell = TableHeader.extend({ addAttributes() { return { ...this.parent?.(), ...widthAttribute, ...fillAttribute }; } });

/**
 * Draws a table with what is worked out from its cells: the column widths,
 * the "#" column (globals.css counts the rows) and the total row. None of it
 * is stored; the PDF works out the same (rich-text.ts, richTablePrint).
 */
class RichTableView {
  dom = document.createElement("div");
  contentDOM = document.createElement("tbody");
  private table = document.createElement("table");
  private columns = document.createElement("colgroup");
  private foot = document.createElement("tfoot");

  constructor(private node: ProseMirrorNode) {
    this.dom.className = "tableWrapper";
    this.foot.contentEditable = "false";
    this.table.append(this.columns, this.contentDOM, this.foot);
    this.dom.append(this.table);
    this.draw();
  }

  update(node: ProseMirrorNode) {
    if (node.type !== this.node.type) return false;
    if (node !== this.node) {
      this.node = node;
      this.draw();
    }
    return true;
  }

  ignoreMutation(mutation: ViewMutationRecord) {
    return mutation.type !== "selection" && !this.contentDOM.contains(mutation.target);
  }

  private draw() {
    const { widths, total, aligns, numberRows } = richTablePrint(this.node.toJSON() as RichTable);
    this.table.toggleAttribute("data-numbered", numberRows);
    this.table.style.minWidth = `${widths.columns.length * 4}rem`;
    const all = numberRows ? [widths.numberColumn, ...widths.columns] : widths.columns;
    this.columns.replaceChildren(...all.map((width) => {
      const column = document.createElement("col");
      column.style.width = `${width}%`;
      return column;
    }));
    this.foot.replaceChildren();
    if (!total) return;
    const row = document.createElement("tr");
    row.setAttribute("aria-label", "Total row");
    if (numberRows) row.append(document.createElement("td"));
    total.cells.forEach((text, index) => {
      const cell = document.createElement("td");
      cell.textContent = text;
      cell.style.textAlign = aligns[index] ?? "left";
      row.append(cell);
    });
    if (total.label === "number") row.cells[0].textContent = "Total";
    this.foot.append(row);
  }
}

/**
 * A click under (or over) the text of a tall cell goes to that cell's text:
 * the browser gives the caret to whatever text is nearest, often another cell's.
 */
function caretInBlankOfCell(view: EditorView, event: MouseEvent): boolean {
  const cell = event.target;
  if (!(cell instanceof HTMLTableCellElement) || event.shiftKey || cell.closest("tfoot")) return false;
  const above = event.clientY < (cell.firstElementChild?.getBoundingClientRect().top ?? 0);
  if (!above && event.clientY <= (cell.lastElementChild?.getBoundingClientRect().bottom ?? Infinity)) return false;
  const start = view.posAtDOM(cell, 0);
  const $start = view.state.doc.resolve(start);
  const selection = above ? Selection.near($start) : Selection.near(view.state.doc.resolve(start + $start.parent.content.size), -1);
  view.dispatch(view.state.tr.setSelection(selection));
  return true;
}

const RichTableNode = Table.extend({
  group: "table",
  addAttributes: () => ({
    numberRows: { default: null, parseHTML: (element) => element.hasAttribute("data-numbered") || null, renderHTML: ({ numberRows }) => (numberRows ? { "data-numbered": "" } : {}) },
    totalRow: { default: null, parseHTML: (element) => element.hasAttribute("data-total") || null, renderHTML: ({ totalRow }) => (totalRow ? { "data-total": "" } : {}) },
  }),
  addNodeView: () => ({ node }) => new RichTableView(node),
  addProseMirrorPlugins() {
    return [...(this.parent?.() ?? []), new Plugin({ props: { handleClick: (view, _, event) => caretInBlankOfCell(view, event) } })];
  },
  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      // In a list one level in, when it can. Else the next cell; in the last one, a new row that keeps the columns' alignment.
      Tab: () => {
        if (!isInTable(this.editor.state)) return false;
        if (canIndentList(this.editor) && this.editor.commands.sinkListItem("listItem")) return true;
        return this.editor.commands.goToNextCell() || addRow(this.editor, 1, 0);
      },
      "Shift-Tab": () => {
        if (!isInTable(this.editor.state)) return false;
        return listDepth(this.editor) > 1 ? this.editor.commands.liftListItem("listItem") : this.editor.commands.goToPreviousCell();
      },
    };
  },
});

/** The full editor: section text and terms. Tables are always understood, so text moved between documents keeps them. */
export const sectionExtensions = [
  StarterKit.configure({ document: false, heading: { levels: [1, 2, 3] }, blockquote: false, code: false, codeBlock: false, horizontalRule: false, link: false, bulletList: false, orderedList: false }),
  RichDocument,
  StyledBulletList,
  StyledOrderedList,
  // Outside the text colour, so the colour shows on it.
  Highlight,
  Accent,
  BlockFormat,
  RichTableNode,
  TableRow,
  RichHeaderCell,
  RichCell,
];

/**
 * What typing and pasting plain characters turns into formatting: "- " and
 * "1. " start a list, **two stars** make bold. Not "*", "_", "~~" or "#":
 * those are characters people mean as they are ("* Prices exclude VAT").
 */
const TYPED = ["bold", "bulletList", "orderedList"];
export const TYPED_RULES = { enableInputRules: TYPED, enablePasteRules: TYPED };

/** A line item's description: lists, indents and marks. */
export const lineExtensions = [
  StarterKit.configure({ heading: false, blockquote: false, code: false, codeBlock: false, horizontalRule: false, link: false, bulletList: false, orderedList: false, trailingNode: false }),
  StyledBulletList,
  StyledOrderedList,
  Highlight,
  Accent,
  BlockFormat,
];

// ---------------------------------------------------------------------------
// Commands

/** A new table where the caret is, with a heading row. On an empty line it takes the line's place. */
export function insertTable(editor: Editor, rows: number, cols: number) {
  const { state } = editor;
  const { $from, empty } = state.selection;
  if (!empty || $from.depth !== 1 || $from.parent.type.name !== "paragraph" || $from.parent.content.size > 0) {
    editor.chain().focus().insertTable({ rows, cols, withHeaderRow: true }).run();
    return;
  }
  const at = $from.before();
  const tr = state.tr.replaceWith(at, $from.after(), createTable(editor.schema, rows, cols, true));
  editor.view.dispatch(tr.setSelection(Selection.near(tr.doc.resolve(at + 1))).scrollIntoView());
  editor.commands.focus();
}

/** How many lists the caret is in, one inside the other. */
function listDepth(editor: Editor) {
  const { $from } = editor.state.selection;
  return Array.from({ length: $from.depth + 1 }, (_, depth) => $from.node(depth)).filter((node) => node.type.name === "listItem").length;
}

const canIndentList = (editor: Editor) => editor.isActive("listItem") && listDepth(editor) < MAX_LIST_DEPTH;

/**
 * Turns the selection into a list, or back. Several selected cells each get
 * their own (the editor's command changes only one: ueberdosis/tiptap#8102).
 */
export function toggleList(editor: Editor, list: "bulletList" | "orderedList") {
  // Several changes, one step to undo: the history takes the later ones as part of the first.
  let first: Transaction | null = null;
  const toggle = () => {
    const chain = editor.chain().focus().command(({ tr }) => {
      if (first) tr.setMeta("appendedTransaction", first);
      else first = tr;
      return true;
    });
    return (list === "bulletList" ? chain.toggleBulletList() : chain.toggleOrderedList()).run();
  };
  const { selection } = editor.state;
  if (!(selection instanceof CellSelection)) return toggle();
  const on = !editor.isActive(list);
  const { map, tableStart, ...rect } = selectedRect(editor.state);
  const cells: number[] = [];
  selection.forEachCell((_, pos) => cells.push(pos));
  // From the last cell to the first, so the ones still to do stay where they are.
  for (const pos of cells.reverse()) {
    const cell = editor.state.doc.nodeAt(pos)!;
    editor.commands.setTextSelection({ from: pos + 2, to: pos + cell.nodeSize - 2 });
    if (editor.isActive(list) !== on) toggle();
  }
  const now = TableMap.get(editor.state.doc.nodeAt(tableStart - 1)!);
  const cellAt = (row: number, column: number) => tableStart + now.map[row * map.width + column];
  return editor.commands.setCellSelection({ anchorCell: cellAt(rect.top, rect.left), headCell: cellAt(rect.bottom - 1, rect.right - 1) });
}

/** Puts the selected list items one level in or out, or the selected paragraphs one step in or out. */
export function changeIndent(editor: Editor, step: 1 | -1): boolean {
  const { state } = editor;
  if (editor.isActive("listItem")) return step > 0 ? canIndentList(editor) && editor.chain().focus().sinkListItem("listItem").run() : editor.chain().focus().liftListItem("listItem").run();
  const { tr } = state;
  // Selected cells are a range each.
  for (const { $from, $to } of state.selection.ranges) {
    state.doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
      if (node.type.name === "listItem") return false;
      if (node.type.name !== "paragraph" && node.type.name !== "heading") return;
      const indent = Math.min(MAX_INDENT, Math.max(0, (node.attrs.indent ?? 0) + step));
      if (indent !== node.attrs.indent) tr.setNodeAttribute(pos, "indent", indent);
    });
  }
  if (tr.docChanged) editor.view.dispatch(tr.scrollIntoView());
  editor.commands.focus();
  return true;
}

/** Aligns the selected paragraphs, or in a table the selected cells. */
export function setAlign(editor: Editor, align: BlockAlign | "left") {
  const inCells = isInTable(editor.state) && align !== "justify";
  // A cell has one alignment: its paragraphs give up their own.
  const value = align === "left" || inCells ? null : align;
  const chain = editor.chain().focus().updateAttributes("paragraph", { textAlign: value }).updateAttributes("heading", { textAlign: value });
  if (inCells) chain.setCellAttribute("align", align === "left" ? null : align);
  chain.run();
}

export function currentAlign(editor: Editor): BlockAlign | "left" {
  const own = (editor.getAttributes("heading").textAlign ?? editor.getAttributes("paragraph").textAlign) as BlockAlign | null | undefined;
  return own ?? (editor.getAttributes("tableCell").align as CellAlign | null | undefined) ?? (editor.getAttributes("tableHeader").align as CellAlign | null | undefined) ?? "left";
}

/** Colours the selected text (null: back to the ordinary colour). */
export function setTextColor(editor: Editor, color: TextColor | null) {
  const chain = editor.chain().focus();
  if (color) chain.setMark("accent", { color: color === "red" ? null : color }).run();
  else chain.unsetMark("accent").run();
}

export function setHighlight(editor: Editor, color: FillColor | null) {
  const chain = editor.chain().focus();
  if (color) chain.setMark("highlight", { color: color === "yellow" ? null : color }).run();
  else chain.unsetMark("highlight").run();
}

export const inTable = (editor: Editor) => isInTable(editor.state);

/** The rows and columns the selection covers, and the table they are in. */
export const tableSelection = (editor: Editor) => selectedRect(editor.state);

/** Runs a change on every cell of the table that `covers` picks, once per cell. */
function eachCell(tr: Transaction, table: ProseMirrorNode, start: number, covers: (rect: { left: number; right: number; top: number; bottom: number }) => boolean, change: (cell: ProseMirrorNode, rect: { left: number; right: number }, pos: number) => Record<string, unknown> | null) {
  const map = TableMap.get(table);
  for (const pos of new Set(map.map)) {
    const rect = map.findCell(pos);
    const cell = table.nodeAt(pos);
    if (!cell || !covers(rect)) continue;
    const attrs = change(cell, rect, start + pos);
    if (attrs) tr.setNodeMarkup(start + pos, undefined, { ...cell.attrs, ...attrs });
  }
}

/** The whole of the table at `pos`, as if every cell were selected: what is added after it goes at its end. */
export function wholeTable(editor: Editor, pos: number): TableRect | null {
  const table = editor.state.doc.nodeAt(pos);
  if (table?.type.name !== "table") return null;
  const map = TableMap.get(table);
  return { map, table, tableStart: pos + 1, top: 0, left: 0, bottom: map.height, right: map.width };
}

/** A new row above or below the selected ones, its cells aligned like their neighbours'. The caret goes to it (in `column`, or its own). */
export function addRow(editor: Editor, side: 1 | -1, column?: number, selected: TableRect = tableSelection(editor)): boolean {
  const { map, table, tableStart, ...rect } = selected;
  const at = side > 0 ? rect.bottom : rect.top;
  const source = side > 0 ? rect.bottom - 1 : rect.top;
  const { tr } = editor.state;
  insertTableRow(tr, { map, table, tableStart, ...rect }, at);
  eachCell(tr, tr.doc.nodeAt(tableStart - 1)!, tableStart, (own) => own.top === at && own.bottom === at + 1, (_, own) => {
    const align = table.nodeAt(map.map[source * map.width + own.left])?.attrs.align;
    return align ? { align } : null;
  });
  return enterCell(editor, tr, tableStart, at, column ?? rect.left);
}

/** A new column beside the selected ones. The caret goes to its first cell. */
export function addColumn(editor: Editor, side: 1 | -1, rect: TableRect = tableSelection(editor)): boolean {
  const at = side > 0 ? rect.right : rect.left;
  const { tr } = editor.state;
  insertColumn(tr, rect, at);
  return enterCell(editor, tr, rect.tableStart, 0, at);
}

/** Makes a change to the table that starts at `tableStart`, with the caret in one of its cells: one step to undo. */
function enterCell(editor: Editor, tr: Transaction, tableStart: number, row: number, column: number): boolean {
  const { map, width } = TableMap.get(tr.doc.nodeAt(tableStart - 1)!);
  editor.view.dispatch(tr.setSelection(Selection.near(tr.doc.resolve(tableStart + map[row * width + column] + 1))).scrollIntoView());
  editor.commands.focus();
  return true;
}

/** Moves the selected rows or columns by one place: the one beside them goes to their other side. The caret goes along. */
export function moveRow(editor: Editor, step: 1 | -1) {
  const { top, bottom, left, tableStart } = tableSelection(editor);
  const [from, to] = step > 0 ? [bottom, top] : [top - 1, bottom - 1];
  moveTableRow({ from, to, select: false })(editor.state, (tr) => enterCell(editor, tr, tableStart, top + step, left));
}
export function moveColumn(editor: Editor, step: 1 | -1) {
  const { left, right, top, tableStart } = tableSelection(editor);
  const [from, to] = step > 0 ? [right, left] : [left - 1, right - 1];
  moveTableColumn({ from, to, select: false })(editor.state, (tr) => enterCell(editor, tr, tableStart, top, left + step));
}

/** Aligns every cell of the selected columns. */
export function alignColumns(editor: Editor, align: CellAlign) {
  const { left, right, table, tableStart } = tableSelection(editor);
  const { tr } = editor.state;
  const inColumns = (rect: { left: number; right: number }) => rect.left >= left && rect.right <= right;
  eachCell(tr, table, tableStart, inColumns, (cell, _, pos) => {
    cell.descendants((node, offset) => {
      if (node.attrs.textAlign) tr.setNodeAttribute(pos + 1 + offset, "textAlign", null);
    });
    return { align: align === "left" ? null : align };
  });
  if (tr.docChanged) editor.view.dispatch(tr);
  editor.commands.focus();
}

/** Sets columns' widths (in tenths of a percent), in one step to undo. `tablePos` is the table's own position. */
export function setColumnWidths(editor: Editor, tablePos: number, widths: Record<number, number>) {
  const table = editor.state.doc.nodeAt(tablePos);
  if (table?.type.name !== "table") return;
  const { tr } = editor.state;
  eachCell(tr, table, tablePos + 1, () => true, (cell, { left, right }) => {
    const own: number[] = Array.from({ length: right - left }, (_, index) => widths[left + index] ?? cell.attrs.colwidth?.[index] ?? 0);
    return own.some((width) => width > 0) ? { colwidth: own } : null;
  });
  if (tr.docChanged) editor.view.dispatch(tr);
}

/** Lets the columns share the table by their text again. */
export function resetColumnWidths(editor: Editor) {
  const { table, tableStart } = tableSelection(editor);
  const { tr } = editor.state;
  eachCell(tr, table, tableStart, () => true, (cell) => (cell.attrs.colwidth ? { colwidth: null } : null));
  if (tr.docChanged) editor.view.dispatch(tr);
  editor.commands.focus();
}

/** Turns "Number rows" or "Total row" of the caret's table on or off. */
export function toggleTableOption(editor: Editor, option: "numberRows" | "totalRow") {
  editor.chain().focus().updateAttributes("table", { [option]: editor.getAttributes("table")[option] ? null : true }).run();
}

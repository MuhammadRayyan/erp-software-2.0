/**
 * The blocks a template page prints with: plain blocks in rows and columns
 * (what the smart parts of parts.ts expand into, and what Advanced edits
 * with Puck, layout-editor.tsx). This module turns a page plus one
 * document's data into HTML: the same functions draw each block in both
 * editors and in the printed PDF (through Chromium), so what is edited is
 * what prints.
 *
 * Plain functions over plain data (no React rendering on the server). Every
 * value from the document is escaped; images are data: URLs only.
 */
import { FILL_COLOR_HEX, TEXT_COLOR_HEX, framedParts, isList, listMarker, printedTable, richTablePrint, type BlockFormat, type RichBlock, type RichDoc, type RichInline, type RichTable, type RichTopBlock } from "@/modules/document-sections/rich-text";
import { IMAGE_GAP_MM, IMAGE_PAGE_MM, imageRows } from "@/modules/document-sections/section-images";
import type { ContentSection, DocumentTermsSection, TextSection } from "@/modules/document-sections/sections";
import { resolveColumnWidths, tableTotalRow } from "@/modules/document-sections/table-layout";
import type { TemplateSettings } from "../template-settings";
import type { DocumentTemplateData, DocumentTemplateVariant, PrintedReport, PrintedPayslip, PrintedStatement } from "../types";
import { HEX_COLOR, ROW_ALIGNS, ROW_ALIGN_DEFAULT, ROW_PADDING_DEFAULT, ROW_PADDING_MAX } from "../template-settings";
import { DOCUMENT_WORDS } from "@/modules/documents/document-words";
import { isStockThanks } from "../closing-line";
import { documentWatermark, watermarkOverlayHtml } from "../document-watermark";
import { taxIdLabel } from "@/modules/tax/trn-validation";
import { fontFaceCss, fontFamilyCss } from "./fonts";
import { imageSize } from "./image-size";
import { A4_HEIGHT_PT, A4_WIDTH_PT, LAST_PAGE_FOOTER, MAX_FRAME_IMAGE_PT, MIN_CONTENT_PT, PAGE_FILL_STYLE, PAGE_NUMBER_STRIP_PT } from "./page-frame";

export { needsLastPagePlacement, placeLastPageFooter, printedPageHeightPt } from "./page-frame";

/** What a block draws from: the document, its labels, and the template's look. */
export type LayoutContext = {
  data: DocumentTemplateData;
  variant: DocumentTemplateVariant;
  settings: TemplateSettings;
  /** Drawn as it prints (the paper view and the PDF): a block with nothing to print on this document leaves no trace. */
  print?: boolean;
};

/** One block as Puck stores it: a type and its props (slot props hold nested blocks). */
export type LayoutItem = { type: string; props: Record<string, unknown> & { id?: string } };
export type LayoutData = { content: LayoutItem[]; root?: { props?: Record<string, unknown> } };

/** Blocks inside columns and zones are printed and read at most this deep (a stored page could nest without end). */
export const MAX_NESTING = 4;

/** Whether a block is switched off: it stays where it is but does not print. */
export const isHidden = (item: LayoutItem) => item.props?.hidden === true;
/** A block switched off (kept in place with its options). */
export const hideBlock = (item: LayoutItem): LayoutItem => ({ ...item, props: { ...item.props, hidden: true } });
/** A block switched on again. */
export function showBlock(item: LayoutItem): LayoutItem {
  if (!isHidden(item)) return item;
  const props = { ...item.props };
  delete props.hidden;
  return { ...item, props };
}

/** The usable items of a stored list: objects with a type (null, strings… are dropped), each with props. */
export function layoutItems(value: unknown): LayoutItem[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): LayoutItem[] => {
    if (!entry || typeof entry !== "object" || typeof (entry as LayoutItem).type !== "string") return [];
    const item = entry as LayoutItem;
    return [item.props && typeof item.props === "object" && !Array.isArray(item.props) ? item : { ...item, props: {} }];
  });
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const lines = (value: string | undefined) => escapeHtml(value).replace(/\r?\n/g, "<br>");
const safeColor = (value: unknown, fallback: string) => (typeof value === "string" && HEX_COLOR.test(value) ? value : fallback);
/** Only a whole base64 image data URL (nothing after the data), escaped for an attribute. */
const safeImage = (value: unknown) =>
  typeof value === "string" && /^data:image\/(png|jpe?g|gif|webp|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/i.test(value) ? escapeHtml(value) : "";
const str = (value: unknown, fallback = "") => (typeof value === "string" ? value : fallback);
const bool = (value: unknown, fallback = true) => (typeof value === "boolean" ? value : fallback);
/** A cell's alignment. Left is where its text starts: at the right for Arabic (see the direction rule in blockCss). */
const align = (value: unknown) => (value === "center" || value === "right" ? value : "start");
/**
 * A block's alignment as CSS. "auto" follows the zone it sits in: the PDF
 * resolves it before drawing (parts.ts zoneBlocks); the Advanced canvas sets
 * --l-align / --l-justify on each zone. Anywhere else it is left.
 */
const textAlign = (value: unknown) => (value === "auto" ? "var(--l-align,left)" : align(value) === "start" ? "left" : align(value));
const justify = (value: unknown) => (value === "auto" ? "var(--l-justify,flex-start)" : align(value) === "right" ? "flex-end" : align(value) === "center" ? "center" : "flex-start");

/** Show switches a block prints off when they were never set; every other show switch prints on. */
const FLAGS_OFF_UNLESS_SET: Record<string, readonly string[]> = { LineItems: ["showProject"], DocumentDetails: ["showSellerTrn", "showDeliveryNotes", "showOwnNumbers"] };

/**
 * Whether a block's show switch is on: its stored value, else what the block
 * prints when it was never set (the print-field registry reads switches
 * through this, so it and the PDF agree).
 */
export function shownFlag(type: string, props: Record<string, unknown>, key: string): boolean {
  const value = props[key];
  if (typeof value === "boolean") return value;
  // Phone, e-mail and website each have a switch; blocks saved before them have one "contact" switch.
  if (type === "CompanyDetails" && (key === "showPhone" || key === "showEmail" || key === "showWebsite")) return bool(props.showContact);
  return !(FLAGS_OFF_UNLESS_SET[type] ?? []).includes(key);
}

function accent(ctx: LayoutContext) {
  return safeColor(ctx.settings.primaryColor, "#356fd0");
}

/** A heading above a block: none, plain bold text, a coloured bar, or an underline. */
function heading(text: string, style: unknown, color: string) {
  if (!text || style === "none") return "";
  if (style === "bar") return `<div class="l-bar" style="background:${color}">${escapeHtml(text)}</div>`;
  if (style === "underline") return `<div class="l-heading" style="border-bottom:1.5px solid ${color}">${escapeHtml(text)}</div>`;
  return `<div class="l-heading">${escapeHtml(text)}</div>`;
}

/** Up to this many characters a number or date is not broken over two lines: that much fits in the narrowest header column. */
const KEEP_TOGETHER = 18;
/** How a value of the document's own details breaks: a short one never, one long word anywhere once it has that much room. */
const detailClass = (value: string) => (value.length <= KEEP_TOGETHER ? "l-keep" : value.split(/\s+/).some((word) => word.length > KEEP_TOGETHER) ? "l-break" : "");

/** Label/value rows: "Label : value" in a table, or label above value. `classOf`: a class for the row of a value. */
function labelRows(rows: [string, string | undefined][], style: unknown, classOf?: (value: string) => string) {
  const present = rows.filter((row): row is [string, string] => Boolean(row[1]));
  if (!present.length) return "";
  if (style === "stacked") {
    return present.map(([label, value]) => `<div class="${["l-stack", classOf?.(value)].filter(Boolean).join(" ")}"><div class="l-label">${escapeHtml(label)}</div><div>${lines(value)}</div></div>`).join("");
  }
  return `<table class="l-kv">${present
    .map(([label, value]) => `<tr${classOf?.(value) ? ` class="${classOf(value)}"` : ""}><td class="l-label">${escapeHtml(label)}</td><td class="l-colon">:</td><td>${lines(value)}</td></tr>`)
    .join("")}</table>`;
}

function richInline(nodes: RichInline[] | undefined) {
  return (nodes ?? [])
    .map((node) => {
      if (node.type === "hardBreak") return "<br>";
      let text = escapeHtml(node.text);
      for (const mark of node.marks ?? []) {
        if (mark.type === "bold") text = `<strong>${text}</strong>`;
        else if (mark.type === "italic") text = `<em>${text}</em>`;
        else if (mark.type === "underline") text = `<u>${text}</u>`;
        else if (mark.type === "strike") text = `<s>${text}</s>`;
        else if (mark.type === "accent") text = `<span style="color:${TEXT_COLOR_HEX[mark.attrs?.color ?? "red"]}">${text}</span>`;
        else if (mark.type === "highlight") text = `<span style="background:${FILL_COLOR_HEX[mark.attrs?.color ?? "yellow"]}">${text}</span>`;
      }
      return text;
    })
    .join("");
}

/** A paragraph's or heading's own alignment and indent (an indent is one bullet's width). */
function blockStyle(format: BlockFormat | undefined) {
  const css = [format?.textAlign ? `text-align:${format.textAlign}` : "", format?.indent ? `margin-left:${format.indent * RICH_INDENT_PX}px` : ""].filter(Boolean).join(";");
  return css ? ` style="${css}"` : "";
}

/** One step of indent on the PDF. */
const RICH_INDENT_PX = 18;

type TableStyle = ReturnType<typeof tableStyle>;

function richBlocks(blocks: RichBlock[]): string {
  return blocks
    .map((block) => {
      if (isList(block)) {
        return `<div class="l-list">${block.content
          .map((item, index) => `<div class="l-li" dir="auto"><span class="l-marker">${escapeHtml(listMarker(block, index))}</span><div>${richBlocks(item.content)}</div></div>`)
          .join("")}</div>`;
      }
      const text = richInline(block.content) || "&nbsp;";
      return block.type === "heading" ? `<p class="l-h${block.attrs.level}"${blockStyle(block.attrs)}>${text}</p>` : `<p${blockStyle(block.attrs)}>${text}</p>`;
    })
    .join("");
}

/** A table inside formatted text, in the look the template gives its tables. Header rows repeat on every page. */
function richTableHtml(source: RichTable, style: TableStyle) {
  const table = printedTable(source);
  if (!table) return "";
  const { headerRows, widths, total, aligns, numberRows } = richTablePrint(table);
  const row = (entry: RichTable["content"][number], number: string, isHead: boolean) => {
    const cells = (entry.content ?? []).map((cell) => {
      const head = cell.type === "tableHeader";
      const css = [
        head ? `background:${style.head};color:${style.headText}` : "",
        cell.attrs?.background ? `background:${FILL_COLOR_HEX[cell.attrs.background]};color:#111827` : "",
        `text-align:${align(cell.attrs?.align)}`,
      ].filter(Boolean).join(";");
      const span = `${cell.attrs?.colspan ? ` colspan="${cell.attrs.colspan}"` : ""}${cell.attrs?.rowspan ? ` rowspan="${cell.attrs.rowspan}"` : ""}`;
      return `<${head ? "th" : "td"}${span} style="${css}">${richBlocks(cell.content)}</${head ? "th" : "td"}>`;
    });
    const first = !numberRows ? "" : isHead ? `<th style="background:${style.head};color:${style.headText};text-align:center">${number}</th>` : `<td style="text-align:center">${number}</td>`;
    return `${first}${cells.join("")}`;
  };
  const headings = table.content.slice(0, headerRows);
  const head = headings.map((entry, index) => `<tr>${row(entry, index === headerRows - 1 ? "#" : "", true)}</tr>`).join("");
  // A heading merged with the cells under it can't stand in a part of its own.
  const repeats = !headings.some((entry, index) => entry.content?.some((cell) => (cell.attrs?.rowspan ?? 1) > headerRows - index));
  const body = table.content
    .slice(headerRows)
    .map((entry, index) => `<tr${style.zebra && index % 2 ? ' class="l-zebra"' : ""}>${row(entry, String(index + 1), false)}</tr>`)
    .join("");
  const totalRow = total
    ? `<tr class="l-grand">${numberRows ? `<td>${total.label === "number" ? "Total" : ""}</td>` : ""}${total.cells.map((cell, index) => `<td style="text-align:${align(aligns[index])}">${escapeHtml(cell)}</td>`).join("")}</tr>`
    : "";
  const cols = `${numberRows ? `<col style="width:${widths.numberColumn}%">` : ""}${widths.columns.map((width) => `<col style="width:${width}%">`).join("")}`;
  return `<table class="${tableClass(style.borders)} l-rich-table"><colgroup>${cols}</colgroup>${head && repeats ? `<thead>${head}</thead>` : ""}<tbody>${repeats ? "" : head}${body}${totalRow}</tbody></table>`;
}

function richTopBlocks(blocks: RichTopBlock[], style: TableStyle) {
  return blocks.map((block) => (block.type === "table" ? richTableHtml(block, style) : richBlocks([block]))).join("");
}

function richDocHtml(doc: RichDoc | null | undefined, style: TableStyle) {
  return doc ? `<div class="l-rich">${richTopBlocks(doc.content, style)}</div>` : "";
}

// ---------------------------------------------------------------------------
// Blocks

type BlockRenderer = (props: Record<string, unknown>, ctx: LayoutContext) => string;

const logo: BlockRenderer = (props, ctx) => {
  const src = safeImage(ctx.settings.logoUrl) || safeImage(ctx.data.logoUrl);
  const height = props.size === "small" ? 40 : props.size === "large" ? 96 : props.size === "xlarge" ? 128 : 64;
  if (!src) return `<div class="l-empty" style="text-align:${textAlign(props.align)}">Logo</div>`;
  return `<div style="text-align:${textAlign(props.align)}"><img src="${src}" alt="" style="max-height:${height}px;max-width:100%"></div>`;
};

const companyDetails: BlockRenderer = (props, ctx) => {
  const { data } = ctx;
  const on = (key: string) => shownFlag("CompanyDetails", props, key);
  const contactLine = [on("showPhone") ? data.companyPhone : undefined, on("showEmail") ? data.companyEmail : undefined, on("showWebsite") ? data.companyWebsite : undefined].filter(Boolean);
  const tagline = str(props.tagline).trim();
  const parts = [
    on("showName") ? `<div class="l-company" style="color:${accent(ctx)}">${escapeHtml(data.companyName)}</div>` : "",
    tagline ? `<div class="l-tagline">${lines(tagline)}</div>` : "",
    on("showAddress") && data.companyAddress ? `<div>${lines(data.companyAddress)}</div>` : "",
    contactLine.length ? `<div>${contactLine.map(escapeHtml).join(" · ")}</div>` : "",
    on("showTrn") && data.sellerTrn ? `<div>TRN: ${escapeHtml(data.sellerTrn)}</div>` : "",
  ];
  return `<div class="l-muted" style="text-align:${textAlign(props.align)}">${parts.join("")}</div>`;
};

/** Our details as a box (heading bar with our name, then label : value rows), beside the customer box. */
const companyBox: BlockRenderer = (props, ctx) => {
  const { data } = ctx;
  const on = (key: string) => shownFlag("CompanyBox", props, key);
  const color = safeColor(props.color, accent(ctx));
  const rows: [string, string | undefined][] = [
    ["Address", on("showAddress") ? data.companyAddress : undefined],
    ["Phone", on("showPhone") ? data.companyPhone : undefined],
    ["E-mail", on("showEmail") ? data.companyEmail : undefined],
    ["TRN", on("showTrn") ? data.sellerTrn : undefined],
  ];
  const boxed = props.box !== "none";
  return `<div class="${boxed ? "l-box" : ""}">${heading(data.companyName, props.headingStyle ?? "bar", color)}<div class="${boxed ? "l-pad" : ""}">${labelRows(rows, props.labelStyle)}</div></div>`;
};

const documentTitle: BlockRenderer = (props, ctx) => {
  const size = props.size === "small" ? 16 : props.size === "large" ? 28 : 22;
  const color = props.color === "text" ? "#111827" : accent(ctx);
  // A title typed on the template is for its documents: a statement or report has its own.
  const text = (ctx.data.statement || ctx.data.report ? "" : str(props.text).trim()) || ctx.variant.title;
  const note = ctx.data.titleNote ? `<div style="text-align:${textAlign(props.align)};font-size:11px;color:#6b7280;margin-top:2px">${escapeHtml(ctx.data.titleNote)}</div>` : "";
  return `<div class="l-title" style="text-align:${textAlign(props.align)};font-size:${size}px;color:${color}">${escapeHtml(text)}</div>${note}`;
};

const documentDetails: BlockRenderer = (props, ctx) => {
  const { data } = ctx;
  const on = (key: string) => shownFlag("DocumentDetails", props, key);
  const due = ctx.variant.showDueDate && data.dueDate && data.dueDate !== "-" ? data.dueDate : undefined;
  // The data names its own second date (Valid until, Delivery date, Invoice…); a label typed on the block wins.
  const typedDue = str(props.dueLabel).trim();
  const dueLabel = typedDue && typedDue.toLowerCase() !== "due date" ? typedDue : data.dueLabel || typedDue || "Due date";
  const rows: [string, string | undefined][] = [
    ...(on("showNumber") ? ([[str(props.numberLabel, "Number"), data.invoiceNumber]] as [string, string][]) : []),
    ...(on("showDate") ? ([[str(props.dateLabel, "Date"), data.invoiceDate]] as [string, string][]) : []),
    // Only when it differs from the issue date (a UAE tax invoice must then show it, Art. 59(1)(f)); "Tax date" on purchases.
    ...(on("showSupplyDate") && data.supplyDate ? ([[data.supplyDateLabel || "Date of supply", data.supplyDate]] as [string, string][]) : []),
    ...(on("showSupplyEmirate") && data.supplyEmirate ? ([["Place of supply", data.supplyEmirate]] as [string, string][]) : []),
    ...(on("showRevised") && data.revisedDate ? ([[str(props.revisedLabel, "Revised"), data.revisedDate]] as [string, string][]) : []),
    ...(on("showDue") && due ? ([[dueLabel, due]] as [string, string][]) : []),
    ...(data.references ?? []).filter((entry) => on(entry.own ? "showOwnNumbers" : "showReferences")).map((entry): [string, string] => [entry.label, entry.value]),
    ...(on("showDeliveryNotes") && data.deliveryNotes ? ([["Delivery notes", data.deliveryNotes]] as [string, string][]) : []),
    ...(on("showSellerTrn") && data.sellerTrn ? ([["TRN", data.sellerTrn]] as [string, string][]) : []),
  ];
  return `<div style="display:flex;justify-content:${justify(props.align)}"><div>${labelRows(rows, props.labelStyle, detailClass)}</div></div>`;
};

const party: BlockRenderer = (props, ctx) => {
  const { data } = ctx;
  // Money in or out of a bank account need not name anyone.
  if (!data.customerName) return `<div class="l-empty">${escapeHtml(ctx.variant.partyLabel)} (no name on this document)</div>`;
  const color = safeColor(props.color, accent(ctx));
  const title = (ctx.data.statement ? "" : str(props.title).trim()) || ctx.variant.partyLabel;
  const on = (key: string) => shownFlag("Party", props, key);
  const rows: [string, string | undefined][] = [
    ["Address", on("showAddress") ? data.customerAddress : undefined],
    ...(on("showAddress") ? (data.partyDetails ?? []).map((row): [string, string] => [row.label, row.value]) : []),
    // Payroll documents say who the employee is, not how to reach them.
    ["E-mail", on("showEmail") && !data.partyDetails ? data.customerEmail : undefined],
    ["Phone", on("showPhone") && !data.partyDetails ? data.customerPhone : undefined],
    [taxIdLabel(data.customerTrn), on("showTrn") && ctx.variant.showBuyerTrn ? data.customerTrn : undefined],
  ];
  const boxed = props.box === "border";
  return `<div class="${boxed ? "l-box" : ""}">${heading(title, props.headingStyle ?? "bar", color)}<div class="${boxed ? "l-pad" : ""}"><div class="l-strong">${escapeHtml(data.customerName)}</div>${labelRows(rows, props.labelStyle)}</div></div>`;
};

/** Where to pay: always the bank account from Banking → Accounts (bank-details.ts), plus the template's payment note. */
const bankDetails: BlockRenderer = (props, ctx) => {
  // Only documents a customer pays from print it (document-capabilities.ts), whatever the template shows.
  if (!ctx.variant.showBank) return `<div class="l-empty">Bank details (not printed on this document)</div>`;
  const bank = ctx.data.bank;
  const note = str(ctx.settings.paymentInstructions).trim();
  if (!bank && !note) return `<div class="l-empty">Bank details (add a bank account with an IBAN under Bank &amp; cash)</div>`;
  const color = safeColor(props.color, accent(ctx));
  const rows: [string, string | undefined][] = bank
    ? [["Bank", bank.bankName], ["Account name", bank.accountName], ["Account no.", bank.accountNumber], ["IBAN", bank.iban], ["SWIFT/BIC", bank.swiftBic]]
    : [];
  const boxed = props.box === "border";
  const title = str(props.title).trim() || "Bank details";
  return `<div class="${boxed ? "l-box" : ""}">${heading(title, props.headingStyle ?? "underline", color)}<div class="${boxed ? "l-pad" : ""}">${labelRows(rows, props.labelStyle)}${note ? `<div style="margin-top:4px">${lines(note)}</div>` : ""}</div></div>`;
};

const subject: BlockRenderer = (props, ctx) => {
  if (!ctx.data.subject) return `<div class="l-empty">Subject (empty on this document)</div>`;
  const label = ctx.data.subjectLabel || str(props.label, "Subject");
  const filled = props.style === "bar";
  return `<div class="l-subject" style="${filled ? "background:#e5e7eb;padding:5px 8px" : ""}"><strong>${escapeHtml(label)}:</strong> <bdi>${escapeHtml(ctx.data.subject)}</bdi></div>`;
};

function tableStyle(props: Record<string, unknown>, ctx: LayoutContext) {
  const head = safeColor(props.headerColor, accent(ctx));
  const headText = safeColor(props.headerTextColor, "#ffffff");
  const borders = props.borders === "none" ? "none" : props.borders === "rows" ? "rows" : "grid";
  return { head, headText, borders, zebra: bool(props.zebra, false) };
}

function tableClass(borders: string) {
  return borders === "grid" ? "l-table l-grid" : borders === "rows" ? "l-table l-rows" : "l-table";
}

type LineRow = DocumentTemplateData["lines"][number];

/** A statement of account in place of the lines: a table per currency ending in its balance, then the aging. */
function statementTables(statement: PrintedStatement, props: Record<string, unknown>, ctx: LayoutContext) {
  const style = tableStyle(props, ctx);
  const several = statement.currencies.length > 1;
  const on = (key: string) => shownFlag("LineItems", props, key);
  const showReference = on("showReference") && statement.currencies.some((entry) => entry.rows.some((row) => row.reference));
  const cell = (tag: "th" | "td", value: string, right: boolean, width = "", whole = right) =>
    `<${tag} style="${tag === "th" ? `background:${style.head};color:${style.headText};` : ""}text-align:${right ? "right" : "left"}${whole ? ";white-space:nowrap" : ""}${width ? `;width:${width}` : ""}">${lines(value)}</${tag}>`;
  const tables = statement.currencies.map((entry) => {
    const columns: { label: string; right?: boolean; width?: string; value: (row: (typeof entry.rows)[number]) => string }[] = [
      { label: "Date", width: "80px", value: (row) => row.date },
      { label: ctx.settings.customDescriptionLabel || "Transaction", value: (row) => row.transaction },
      ...(showReference ? [{ label: "Reference", width: "17%", value: (row: (typeof entry.rows)[number]) => row.reference ?? "" }] : []),
      { label: "Debit", right: true, width: "82px", value: (row) => row.debit },
      { label: "Credit", right: true, width: "82px", value: (row) => row.credit },
      { label: `Balance (${entry.currencyCode})`, right: true, width: "106px", value: (row) => row.balance },
    ];
    const head = columns.map((column) => cell("th", column.label, Boolean(column.right), column.width)).join("");
    const body = entry.rows.length
      ? entry.rows.map((row, index) => `<tr${style.zebra && index % 2 ? ' class="l-zebra"' : ""}>${columns.map((column, at) => cell("td", column.value(row), Boolean(column.right), "", at === 0 || column.right)).join("")}</tr>`).join("")
      : `<tr><td colspan="${columns.length}">No transactions</td></tr>`;
    const closing = `<tr class="l-grand"><td colspan="${columns.length - 3}">Closing balance</td>${[entry.debit, entry.credit, entry.balance].map((value) => cell("td", value, true)).join("")}</tr>`;
    return `<div class="l-section">${several ? heading(entry.currencyCode, "plain", "") : ""}<table class="${tableClass(style.borders)}"><thead><tr>${head}</tr></thead><tbody>${body}${closing}</tbody></table></div>`;
  });
  if (!on("showAging")) return tables.join("");
  const buckets = ["Not due", "1–30 days", "31–60 days", "61–90 days", "Over 90 days", "Total"];
  const agingHead = `${several ? cell("th", "Currency", false) : ""}${buckets.map((label) => cell("th", label, true)).join("")}`;
  const agingBody = statement.currencies
    .map((entry) => `<tr>${several ? cell("td", entry.currencyCode, false) : ""}${entry.aging.map((value) => cell("td", value, true)).join("")}</tr>`)
    .join("");
  const title = several ? "Aging" : `Aging (${statement.currencies[0]?.currencyCode ?? ""})`;
  return `${tables.join("")}<div class="l-section" style="page-break-inside:avoid;margin-top:14px">${heading(title, "plain", "")}<table class="${tableClass(style.borders)}"><thead><tr>${agingHead}</tr></thead><tbody>${agingBody}</tbody></table></div>`;
}

/** A payslip's earnings with its deductions beside them, row by row, each side ending in its total. */
function payslipTable(payslip: PrintedPayslip, props: Record<string, unknown>, ctx: LayoutContext) {
  const style = tableStyle(props, ctx);
  const sides = [
    { title: "Earnings", rows: payslip.earnings, total: "Gross earnings", sum: payslip.gross },
    ...(payslip.deductions.length ? [{ title: "Deductions", rows: payslip.deductions, total: "Total deductions", sum: payslip.totalDeductions }] : []),
  ];
  // The deductions stand a little apart from the earnings.
  const apart = (index: number) => (index ? ";padding-left:18px" : "");
  const head = sides.map((side, index) => `<th style="background:${style.head};color:${style.headText};text-align:left${apart(index)}">${side.title}</th><th style="background:${style.head};color:${style.headText};text-align:right;width:104px">Amount (${escapeHtml(payslip.currencyCode)})</th>`).join("");
  const cells = (label: string, value: string, index: number) => `<td style="text-align:left${apart(index)}">${lines(label)}</td><td style="text-align:right;white-space:nowrap">${escapeHtml(value)}</td>`;
  const body = Array.from({ length: Math.max(...sides.map((side) => side.rows.length), 1) }, (_, index) =>
    `<tr${style.zebra && index % 2 ? ' class="l-zebra"' : ""}>${sides.map((side, at) => cells(side.rows[index]?.label ?? "", side.rows[index]?.amount ?? "", at)).join("")}</tr>`).join("");
  const totals = `<tr class="l-grand">${sides.map((side, index) => cells(side.total, side.sum, index)).join("")}</tr>`;
  const net = props.totalsInTable ? `<tr class="l-grand"><td colspan="${sides.length * 2 - 1}" style="text-align:right">Net pay</td><td style="text-align:right;white-space:nowrap">${escapeHtml(payslip.net)}</td></tr>` : "";
  return `<table class="${tableClass(style.borders)}"><thead><tr>${head}</tr></thead><tbody>${body}${totals}${net}</tbody></table>`;
}

/** Under a payslip's net pay: its advances, what was paid of it, and the year so far. */
function payslipNotes(payslip: PrintedPayslip, props: Record<string, unknown>, ctx: LayoutContext) {
  const on = (key: string) => shownFlag("Totals", props, key);
  const table = (title: string, columns: [string, boolean][], rows: string[][]) =>
    `<div class="l-section" style="page-break-inside:avoid;margin-top:14px">${heading(title, "underline", accent(ctx))}<table class="l-table l-rows"><thead><tr>${columns.map(([label, right]) => `<th style="text-align:${right ? "right" : "left"};color:#374151">${escapeHtml(label)}</th>`).join("")}</tr></thead><tbody>${rows
      .map((row) => `<tr>${row.map((value, index) => `<td style="text-align:${columns[index][1] ? "right;white-space:nowrap" : "left"}">${escapeHtml(value)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  const money = `(${payslip.currencyCode})`;
  return [
    on("showAdvances") && payslip.advances.length
      ? table("Advances", [["Advance", false], ["Given on", false], [`Amount ${money}`, true], ["Deducted now", true], ["Balance", true]], payslip.advances.map((row) => [row.number, row.date, row.amount, row.deducted, row.balance]))
      : "",
    on("showPayments") && payslip.payments.length
      ? table("Payment", [["Date", false], ["Paid from", false], [`Amount ${money}`, true]], [...payslip.payments.map((row) => [row.date, row.from, row.amount]), ...(payslip.toPay ? [["Still to pay", "", payslip.toPay]] : [])])
      : "",
    on("showYearToDate")
      ? table("Year to date", [[`Gross earnings ${money}`, true], ["Deductions", true], ["Net pay", true]], [[payslip.yearToDate.gross, payslip.yearToDate.deductions, payslip.yearToDate.net]])
      : "",
  ].join("");
}

/** A report's tables in place of the lines. A table of many columns prints smaller, so it fits the page. */
function reportTables(report: PrintedReport, props: Record<string, unknown>, ctx: LayoutContext) {
  const style = tableStyle(props, ctx);
  const drawn = report.tables.map((table) => {
    const size = table.columns.length > 8 ? "font-size:7.4pt" : table.columns.length > 6 ? "font-size:8.2pt" : "font-size:9.5pt";
    const align = (index: number) => `text-align:${table.columns[index]?.right ? "right;white-space:nowrap" : "left"}`;
    const head = table.columns
      .map((column) => `<th style="background:${style.head};color:${style.headText};text-align:${column.right ? "right" : "left"}${column.width ? `;width:${column.width}` : ""}">${escapeHtml(column.label)}</th>`)
      .join("");
    const body = table.rows.map((row) => {
      const look = row.kind === "heading" ? "background:#f3f4f6;font-weight:700;" : row.kind === "total" ? "font-weight:600;border-top:1px solid #9ca3af;" : row.kind === "grand" ? "font-weight:700;border-top:1.5px solid #111827;" : "";
      const indent = row.indent ? `;padding-left:${6 + 14 * row.indent}px` : "";
      // A heading stays with the first of its rows.
      // The name of a heading or total runs over the empty cells after it.
      const next = row.kind ? row.cells.findIndex((value, index) => index > 0 && value !== "") : 1;
      const span = next < 0 ? row.cells.length : next;
      const cells = row.cells.map((value, index) => (index > 0 && index < span ? "" : `<td${index === 0 && span > 1 ? ` colspan="${span}"` : ""} style="${look}${align(index)}${index === 0 ? indent : ""}">${lines(value)}</td>`));
      return `<tr${row.kind === "heading" ? ' style="break-after:avoid"' : ""}>${cells.join("")}</tr>`;
    }).join("");
    const empty = `<tr><td colspan="${table.columns.length}">Nothing to show</td></tr>`;
    return `<div class="l-section">${table.title ? heading(table.title, "plain", "") : ""}<table class="${tableClass(style.borders)}" style="${size}"><thead><tr>${head}</tr></thead><tbody>${body || empty}</tbody></table></div>`;
  });
  return drawn.join("") || `<div class="l-section">Nothing to show</div>`;
}

const lineItems: BlockRenderer = (props, ctx) => {
  const { data, variant, settings } = ctx;
  if (data.report) return reportTables(data.report, props, ctx);
  if (data.statement) return statementTables(data.statement, props, ctx);
  if (data.payslip) return payslipTable(data.payslip, props, ctx);
  const style = tableStyle(props, ctx);
  // Columns: the block's own switches (print fields); empty columns are left out.
  const on = (key: string) => shownFlag("LineItems", props, key);
  const showTax = variant.showTax && on("showTax") && data.lines.some((line) => line.tax);
  const showDiscount = on("showDiscount") && data.lines.some((line) => line.discount);
  const showProject = on("showProject") && data.lines.some((line) => line.project);
  const showUnit = variant.showLineDetails && on("showUnit") && data.lines.some((line) => line.unit);
  const showNotes = on("showLineNotes");
  const showLineFields = on("showLineCustomFields");
  const showBase = on("showBaseAmount");
  const cols: { label: string; align: "left" | "right" | "center"; width?: string; cell: (line: LineRow, index: number) => string }[] = [
    ...(on("numbered") ? [{ label: "#", align: "center" as const, width: "28px", cell: (_l: unknown, index: number) => String(index + 1) }] : []),
    {
      label: settings.customDescriptionLabel || "Description",
      align: "left",
      cell: (line) =>
        `${line.descriptionRich ? richDocHtml(line.descriptionRich, style) : lines(line.description)}${showNotes && line.note ? `<div class="l-muted">${lines(line.note)}</div>` : ""}${showLineFields ? (line.customFields ?? []).map((f) => `<div class="l-muted">${escapeHtml(f.name)}: ${escapeHtml(f.value)}</div>`).join("") : ""}`,
    },
    ...(variant.showLineDetails && on("showQuantity") ? [{ label: settings.customQuantityLabel || "Qty", align: "right" as const, width: "60px", cell: (line: LineRow) => escapeHtml(line.quantity) }] : []),
    ...(showProject ? [{ label: "Project", align: "left" as const, width: "90px", cell: (line: LineRow) => escapeHtml(line.project) }] : []),
    ...(showUnit ? [{ label: "Unit", align: "center" as const, width: "50px", cell: (line: LineRow) => escapeHtml(line.unit) }] : []),
    ...(variant.showLineDetails && on("showUnitPrice") ? [{ label: settings.customUnitPriceLabel || data.unitPriceLabel || DOCUMENT_WORDS.unitPrice, align: "right" as const, width: "90px", cell: (line: LineRow) => escapeHtml(line.unitPrice) }] : []),
    ...(showDiscount ? [{ label: settings.customDiscountLabel || "Discount", align: "right" as const, width: "70px", cell: (line: LineRow) => escapeHtml(line.discount) }] : []),
    // The tax code with its rate ("UAE VAT 5%") on one line.
    ...(showTax ? [{ label: settings.customTaxLabel || "Tax", align: "right" as const, width: "80px", cell: (line: LineRow) => `<span style="white-space:nowrap">${escapeHtml(line.tax)}</span>` }] : []),
    ...(on("showAmount") ? [{ label: settings.customAmountLabel || data.amountLabel || DOCUMENT_WORDS.amount, align: "right" as const, width: "100px", cell: (line: LineRow) => `${escapeHtml(line.amount)}${showBase && line.baseAmount ? `<div class="l-base">${escapeHtml(line.baseAmount)}</div>` : ""}` }] : []),
  ];
  const headRow = cols
    .map((col) => `<th style="background:${style.head};color:${style.headText};text-align:${align(col.align)}${col.width ? `;width:${col.width}` : ""}">${escapeHtml(col.label)}</th>`)
    .join("");
  const body = data.lines
    .map((line, index) => `<tr${style.zebra && index % 2 ? ' class="l-zebra"' : ""}>${cols.map((col) => `<td style="text-align:${align(col.align)}">${col.cell(line, index)}</td>`).join("")}</tr>`)
    .join("");
  // Totals inside the table, under the last column (as on many printed tax invoices); a table of the description alone puts each label beside its value.
  const totalRow = ([label, value, strong]: [string, string, boolean]) =>
    cols.length > 1
      ? `<tr class="${strong ? "l-grand" : ""}"><td colspan="${cols.length - 1}" style="text-align:right;font-weight:${strong ? 700 : 600}">${escapeHtml(label)}</td><td style="text-align:right">${escapeHtml(value)}</td></tr>`
      : `<tr class="${strong ? "l-grand" : ""}"><td style="text-align:right"><span style="font-weight:${strong ? 700 : 600}">${escapeHtml(label)}</span>&nbsp;&nbsp;${escapeHtml(value)}</td></tr>`;
  const foot = props.totalsInTable ? `<tfoot>${totalRows(props, ctx).map(totalRow).join("")}</tfoot>` : "";
  // Spare space in the line table: an empty row that takes it, so the grid runs down to the totals (renderLayoutDocument).
  const fill = props.fillRow === true ? `<tr class="l-fill">${cols.map(() => "<td></td>").join("")}</tr>` : "";
  return `<table class="${tableClass(style.borders)} l-items"><thead><tr>${headRow}</tr></thead><tbody>${body}${fill}</tbody>${foot}</table>`;
};

/** Subtotal, discount, VAT and total rows ([label, value, isGrandTotal]). */
function totalRows(props: Record<string, unknown>, ctx: LayoutContext): [string, string, boolean][] {
  const { data, variant } = ctx;
  // A settlement's subtotal would only repeat its total; a payslip's gross and deductions are in its table.
  if (data.payslip) return [[str(props.totalLabel).trim() || variant.totalLabel, data.total, true]];
  // Nor does it say anything new where there is neither VAT nor a discount (a delivery note).
  const subtotal = (variant.showLineDetails && variant.showTax) || data.discount ? data.subtotal : undefined;
  const typed = str(props.subtotalLabel).trim();
  const rows: [string, string | undefined, boolean][] = [
    ...(data.onlyExtraTotals ? [] : ([
      [data.subtotalLabel || typed || (data.discount ? DOCUMENT_WORDS.beforeDiscount : DOCUMENT_WORDS.beforeVat), subtotal, false],
      ...(data.discount ? ([[data.discountLabel || "Discount", `-${data.discount}`, false], [DOCUMENT_WORDS.beforeVat, data.taxableAmount, false]] as [string, string, boolean][]) : []),
      ...(variant.showTax ? ([[str(props.taxLabel).trim() || DOCUMENT_WORDS.vat, data.tax, false]] as [string, string, boolean][]) : []),
      [str(props.totalLabel).trim() || variant.totalLabel, data.total, true],
    ] as [string, string | undefined, boolean][])),
    ...(data.extraTotals ?? []).filter((row) => !row.paid || shownFlag("Totals", props, "showPaid")).map((row) => [row.label, row.value, Boolean(row.strong)] as [string, string, boolean]),
  ];
  return rows.filter((row): row is [string, string, boolean] => Boolean(row[1]));
}

function wordsBand(props: Record<string, unknown>, ctx: LayoutContext) {
  const color = accent(ctx);
  return shownFlag("Totals", props, "showInWords") && ctx.data.totalInWords
    ? `<div class="l-words" style="background:${props.wordsStyle === "bar" ? color : "#f3f4f6"};color:${props.wordsStyle === "bar" ? "#fff" : "#111827"}">${escapeHtml(ctx.data.totalInWords)}</div>`
    : "";
}

/**
 * Under the totals: the exchange rate with the base-currency totals and VAT (a UAE tax invoice in
 * a foreign currency must show the VAT in AED and the rate, Executive Regulation Art. 59(1)(k)),
 * and the reverse-charge statement (Art. 59(1)(l)).
 */
function totalsNotes(props: Record<string, unknown>, ctx: LayoutContext) {
  const notes = [
    shownFlag("Totals", props, "showForeign") && ctx.data.foreignDetail ? ctx.data.foreignDetail : "",
    shownFlag("Totals", props, "showReverseCharge") && ctx.data.reverseChargeNote ? ctx.data.reverseChargeNote : "",
  ].filter(Boolean);
  return notes.map((note) => `<div class="l-total-note">${lines(note)}</div>`).join("");
}

/**
 * A sales credit note's values (Executive Regulation Art. 60(1)(e)): the value on the tax invoice, the
 * correct value, the difference and the VAT on the difference in AED. Always printed with the totals.
 */
function creditValues(props: Record<string, unknown>, ctx: LayoutContext) {
  const rows = (ctx.data.creditNoteValues ?? []).filter((row) => row.value);
  if (!rows.length) return "";
  const width = !props.inTable && props.width === "full" ? "100%" : "50%";
  return `<table class="l-totals l-credit-values" style="width:${width};margin-left:auto">${rows
    .map((row) => `<tr><td>${escapeHtml(row.label)}</td><td style="text-align:right">${escapeHtml(row.value)}</td></tr>`)
    .join("")}</table>`;
}

const totals: BlockRenderer = (props, ctx) => {
  const color = accent(ctx);
  const { payslip, consent } = ctx.data;
  // The employee's written consent to the deduction (Labour Law, Article 25), with room to sign.
  const signed = consent
    ? `<div class="l-section" style="page-break-inside:avoid;margin-top:18px"><div>${lines(consent.text)}</div><div style="display:flex;justify-content:space-between;margin-top:56px">${[consent.signer, "Date"].map((label) => `<div style="min-width:220px;border-top:1px solid #6b7280;padding-top:4px">${escapeHtml(label)}</div>`).join("")}</div></div>`
    : "";
  // The totals, the amount in words and what explains them stay on one page.
  const explained = payslip ? "" : `${creditValues(props, ctx)}${totalsNotes(props, ctx)}`;
  const after = `${payslip ? payslipNotes(payslip, props, ctx) : ""}${signed}`;
  const together = (html: string, after = "") => (html ? `<div class="l-together${after}">${html}</div>` : "");
  // Totals printed inside the line items table: only the amount in words and what follows the totals are left here.
  if (props.inTable) return `${together(`${wordsBand(props, ctx)}${explained}`, " l-with-table")}${after}`;
  const rows = totalRows(props, ctx);
  const width = props.width === "full" ? "100%" : "50%";
  const table = `<table class="l-totals" style="width:${width};margin-left:auto">${rows
    .map(([label, value, strong]) => `<tr class="${strong ? "l-grand" : ""}" style="${strong ? `color:${color};border-top:1.5px solid ${color}` : ""}"><td>${escapeHtml(label)}</td><td style="text-align:right">${escapeHtml(value)}</td></tr>`)
    .join("")}</table>`;
  return `${together(`${heading(str(props.title), "bar", color)}${table}${wordsBand(props, ctx)}${explained}`)}${after}`;
};

const sectionNumber = (value: number) => String(Math.round(value * 1000) / 1000);

/**
 * A section's pictures in rows, each with its name. A row is as wide as on
 * the form, or narrower where the page leaves less room (or is too low for
 * its pictures and their names), and is never cut by the end of a page.
 */
const NAME_ROOM_MM = 14;
function sectionImageRows(section: TextSection, ctx: LayoutContext): string[] {
  const { imagesPath } = ctx.data;
  if (!section.images?.length || !imagesPath) return [];
  const room = contentHeightMm(ctx.settings) - NAME_ROOM_MM;
  return imageRows(section.images).map(({ images, width: ownWidth }) => {
    const tallest = Math.max(...images.map(({ image, width, fill }) => (width * fill * image.height) / image.width));
    const rowWidth = ownWidth * Math.min(1, room / tallest);
    const pictures = images.map(({ image, width, fill }) => {
      const name = image.name ? `<div class="l-image-name" dir="auto">${escapeHtml(image.name)}</div>` : "";
      // A small picture is not blown up beyond its own pixels.
      return `<div class="l-image" style="flex:${sectionNumber(width)} 1 0"><img src="${escapeHtml(imagesPath)}${escapeHtml(image.id)}" alt="" width="${image.width}" height="${image.height}" style="width:min(${sectionNumber(fill * 100)}%,${image.width}px)">${name}</div>`;
    });
    return `<div class="l-image-row" style="width:${sectionNumber((rowWidth / IMAGE_PAGE_MM) * 100)}%;max-width:${sectionNumber(rowWidth)}mm">${pictures.join("")}</div>`;
  });
}
const imagesHtml = (rows: readonly string[]) => (rows.length ? `<div class="l-images">${rows.join("")}</div>` : "");

/**
 * A text shown as one table: its title is the first row, its text is in rows
 * as wide as the frame, and the tables in it are rows of the same frame. Each
 * part is a table of the full width, so that a header row still repeats on
 * every page; .l-merged lets their borders meet.
 */
function framedTextHtml(section: TextSection, headingStyle: unknown, style: TableStyle, images: readonly string[]) {
  const parts = framedParts(section.body);
  const row = (cells: string, name = "") => `<table class="${tableClass(style.borders)}${name}"><tbody><tr>${cells}</tr></tbody></table>`;
  const title = !section.title || headingStyle === "none"
    ? ""
    : headingStyle === "bar"
      ? row(`<th style="background:${style.head};color:${style.headText};text-align:left">${escapeHtml(section.title)}</th>`, " l-merged-title")
      : row(`<td class="l-heading"${headingStyle === "underline" ? ` style="border-bottom:1.5px solid ${style.head}"` : ""}>${escapeHtml(section.title)}</td>`, " l-merged-title");
  // A text without tables can be numbered; a table in it has numbers of its own.
  const number = section.numberRows && parts.length === 1 && Array.isArray(parts[0]) ? '<td style="width:28px;text-align:center">1</td>' : "";
  const body = parts.map((part) => (Array.isArray(part) ? row(`${number}<td><div class="l-rich">${richBlocks(part)}</div></td>`, " l-merged-text") : richTableHtml(part, style)));
  // Each row of pictures is one of the table: the end of a page then falls between two of them.
  body.push(...images.map((entry) => row(`<td>${imagesHtml([entry])}</td>`, " l-merged-text")));
  return `<div class="l-merged l-rich">${title}${body.join("")}</div>`;
}

function contentSectionHtml(section: ContentSection, props: Record<string, unknown>, ctx: LayoutContext) {
  const style = tableStyle(props, ctx);
  const headingStyle = props.headingStyle ?? "bar";
  if (section.kind === "text" && section.showAsTable) return framedTextHtml(section, headingStyle, style, sectionImageRows(section, ctx));
  const title = section.title ? heading(section.title, headingStyle, style.head) : "";
  if (section.kind === "text") return `${title}${richDocHtml(section.body, style)}${imagesHtml(sectionImageRows(section, ctx))}`;
  const widths = resolveColumnWidths(section);
  const total = section.totalRow ? tableTotalRow(section) : null;
  const head = `${section.numberRows ? `<th style="background:${style.head};color:${style.headText};width:${widths.numberColumn}%">#</th>` : ""}${section.columns
    .map((col, i) => `<th style="background:${style.head};color:${style.headText};text-align:${align(col.align)};width:${widths.columns[i]}%">${escapeHtml(col.label)}</th>`)
    .join("")}`;
  const body = section.rows
    .map((row, index) => `<tr${style.zebra && index % 2 ? ' class="l-zebra"' : ""}>${section.numberRows ? `<td style="text-align:center">${index + 1}</td>` : ""}${section.columns.map((col, i) => `<td style="text-align:${align(col.align)}">${lines(row.cells[i])}</td>`).join("")}</tr>`)
    .join("");
  const totalRow = total
    ? `<tr class="l-grand">${section.numberRows ? `<td>${total.label === "number" ? "Total" : ""}</td>` : ""}${total.cells.map((cell, i) => `<td style="text-align:${align(section.columns[i]?.align)}">${i === total.label ? "Total" : escapeHtml(cell)}</td>`).join("")}</tr>`
    : "";
  return `${title}<table class="${tableClass(style.borders)}"><thead><tr>${head}</tr></thead><tbody>${body}${totalRow}</tbody></table>`;
}

/**
 * The space a block puts between its sections (`sectionGap`, pt): each
 * section but the last ends with it, so the space after the last stays the
 * block's own. Unset: the stylesheet's (.l-section, 10px).
 */
function betweenSections(props: Record<string, unknown>, index: number, count: number) {
  const gap = sectionGapOf(props);
  return gap === null || index >= count - 1 ? "" : ` style="margin-bottom:${gap}pt"`;
}

const sections: BlockRenderer = (props, ctx) => {
  const placement = props.placement === "below" ? "below" : "above";
  const list = (ctx.data.contentSections ?? []).filter((section) => section.placement === placement);
  if (!list.length) return `<div class="l-empty">Sections ${placement} the lines (none on this document)</div>`;
  // data-section: lets checks (and the e2e suite) find a section by its title.
  return list
    .map((section, index) => `<div class="l-section"${betweenSections(props, index, list.length)} data-section="${escapeHtml(section.title ?? "")}">${contentSectionHtml(section, props, ctx)}</div>`)
    .join("");
};

function termsHtml(section: DocumentTermsSection, props: Record<string, unknown>, ctx: LayoutContext, between = "") {
  const color = safeColor(props.headingColor, "#e5e7eb");
  const dark = color.toLowerCase() !== "#e5e7eb";
  const title = props.headingStyle === "plain"
    ? `<div class="l-heading">${escapeHtml(section.title)}</div>`
    : `<div class="l-bar" style="background:${color};color:${dark ? "#fff" : "#111827"}">${escapeHtml(section.title)}</div>`;
  return `<div class="l-section"${between}>${section.title ? title : ""}${richDocHtml(section.body, tableStyle(props, ctx))}</div>`;
}

const terms: BlockRenderer = (props, ctx) => {
  const list = ctx.data.termsSections ?? [];
  const heading = str(props.title).trim();
  if (!list.length && !ctx.data.terms) return `<div class="l-empty">Terms and conditions (none on this document)</div>`;
  const body = list.length ? list.map((section, index) => termsHtml(section, props, ctx, betweenSections(props, index, list.length))).join("") : `<div>${lines(ctx.data.terms)}</div>`;
  return `<div data-terms>${heading ? `<div class="l-terms-title">${escapeHtml(heading)}</div>` : ""}${body}</div>`;
};

const customFields: BlockRenderer = (props, ctx) => {
  const fields = ctx.data.customFields ?? [];
  if (!fields.length) return `<div class="l-empty">Custom fields (none on this document)</div>`;
  return labelRows(fields.map((field) => [field.name, field.value]), props.labelStyle);
};

/** The document's own notes. */
const notes: BlockRenderer = (props, ctx) => {
  const value = str(ctx.data.notes).trim();
  if (!value) return `<div class="l-empty">Notes (none on this document)</div>`;
  const title = typeof props.title === "string" ? props.title.trim() : "Notes";
  return `${heading(title, props.headingStyle ?? "plain", safeColor(props.color, accent(ctx)))}<div>${lines(value)}</div>`;
};

const text: BlockRenderer = (props, ctx) => {
  const value = str(props.text);
  if (ctx.data.noThanks && isStockThanks(value)) return "";
  if (!value.trim()) return `<div class="l-empty">Text</div>`;
  const weight = props.bold ? "font-weight:700;" : "";
  const boxed = props.boxed ? "border:1px solid #d1d5db;border-radius:4px;padding:8px 10px;" : "";
  return `<div style="text-align:${props.align === "auto" ? textAlign("auto") : align(props.align)};${weight}${boxed}">${lines(value)}</div>`;
};

const signature: BlockRenderer = (props, ctx) => {
  // A customer's signature line prints without the company's signature image.
  const image = shownFlag("Signature", props, "showImage") ? safeImage(ctx.settings.signatureImageUrl) : "";
  const label = str(props.label).trim() || ctx.settings.signatureLabel || "Authorized Signatory";
  return `<div style="text-align:${textAlign(props.align)}"><div style="height:56px">${image ? `<img src="${image}" alt="" style="max-height:56px">` : ""}</div><div style="display:inline-block;min-width:180px;border-top:1px solid #6b7280;padding-top:4px">${escapeHtml(label)}</div></div>`;
};

/** A Spacer's own height in pt (`height`, set on its slider), or null: its size (small, medium, large) decides. */
export const spacerHeightOf = (props: Record<string, unknown>) => points(props.height, SPACER_HEIGHT_MAX);

/** A Spacer's height in pt as its slider shows it: its own, else its size's (8, 16 or 32 px). */
export function spacerHeightPt(props: Record<string, unknown> | undefined): number {
  const own = spacerHeightOf(props ?? {});
  if (own !== null) return own;
  return props?.size === "small" ? 6 : props?.size === "large" ? 24 : 12;
}

const spacer: BlockRenderer = (props, ctx) => {
  const own = spacerHeightOf(props);
  const unit = own === null ? "px" : "pt";
  const height = own ?? (props.size === "small" ? 8 : props.size === "large" ? 32 : 16);
  if (!props.line) return `<div style="height:${height}${unit}"></div>`;
  // The line: grey by default, or the template colour / a colour of its own (a band under the header).
  const color = props.lineColor === "accent" ? accent(ctx) : safeColor(props.lineColor, "#d1d5db");
  const thickness = Math.min(Math.max(Math.round(Number(props.thickness) || 1), 1), 12);
  return `<div style="height:${height / 2}${unit}"></div><hr style="border:0;border-top:${thickness}px solid ${color};margin:0"><div style="height:${height / 2}${unit}"></div>`;
};

export const LAYOUT_BLOCKS: Record<string, BlockRenderer> = {
  Logo: logo,
  CompanyDetails: companyDetails,
  CompanyBox: companyBox,
  DocumentTitle: documentTitle,
  DocumentDetails: documentDetails,
  Party: party,
  Subject: subject,
  LineItems: lineItems,
  Totals: totals,
  Sections: sections,
  Terms: terms,
  BankDetails: bankDetails,
  CustomFields: customFields,
  Notes: notes,
  Text: text,
  Signature: signature,
  Spacer: spacer,
};

/** Column widths (percent) for a Columns block. */
export function columnWidths(props: Record<string, unknown>): number[] {
  const count = Math.min(Math.max(Number(props.columns) || 2, 1), 3);
  if (count === 2 && props.split === "wide-left") return [62, 38];
  if (count === 2 && props.split === "wide-right") return [38, 62];
  if (count === 3 && props.split === "wide-middle") return [28, 44, 28];
  return Array.from({ length: count }, () => 100 / count);
}

export const COLUMN_SLOTS = ["column1", "column2", "column3"] as const;

/** Row blocks (columns side by side); named variants show their name in the editor's outline. */
export const ROW_TYPES = new Set(["Columns", "HeaderRow", "DetailsRow", "FooterRow"]);

const PARTS_OF_A_DOCUMENT = new Set(["Subject", "CustomFields", "Sections", "Totals", "Notes", "Terms", "SubjectPart", "SectionsPart", "TotalsPart", "NotesPart", "TermsPart"]);

/** What a report prints of a page: its header (and your details, wherever they are), then its tables. */
const PARTS_OF_A_REPORT = new Set(["Logo", "CompanyDetails", "CompanyBox", "DocumentTitle", "DocumentDetails", "LineItems", "Spacer"]);

/**
 * Whether a block or part can be on the document at all (nor has it a place in
 * the editor): a statement of account has no subject, sections, totals, notes
 * or terms and is not signed by the customer; a payslip or an advance has no
 * customer (an advance has the employee's own signature); a report has only a header.
 */
export function belongsOn(item: LayoutItem, ctx: LayoutContext): boolean {
  if (ctx.data.report) return PARTS_OF_A_REPORT.has(item.type) || isRow(item);
  if (item.type === "Signature" && item.props?.party === "customer" && (ctx.data.statement || ctx.data.partyDetails)) return false;
  return !ctx.data.statement || !PARTS_OF_A_DOCUMENT.has(item.type);
}

const isRow = (item: LayoutItem) => ROW_TYPES.has(item.type);

/** Draws one block (Columns recursively, to a limited depth); unknown types, unusable and hidden items draw nothing. */
export function renderBlockHtml(item: LayoutItem, ctx: LayoutContext, depth = 0): string {
  if (!item || typeof item !== "object" || typeof item.type !== "string") return "";
  // A hidden block stays where it is (in its zone or column) but does not print.
  if (item.props && typeof item.props === "object" && item.props.hidden === true) return "";
  if (ROW_TYPES.has(item.type)) {
    if (depth >= MAX_NESTING) return "";
    const props = item.props ?? {};
    const widths = columnWidths(props);
    const gap = props.gap === "none" ? 0 : props.gap === "large" ? 24 : 12;
    const valign = props.verticalAlign === "center" ? "middle" : props.verticalAlign === "bottom" ? "bottom" : "top";
    const cells = widths
      .map((width, i) => {
        const children = layoutItems(props[COLUMN_SLOTS[i]]);
        return `<td style="width:${width}%;vertical-align:${valign};padding:0 ${i < widths.length - 1 ? gap / 2 : 0}px 0 ${i > 0 ? gap / 2 : 0}px">${renderBlockList(children, ctx, depth + 1).join("")}</td>`;
      })
      .join("");
    return `<table class="l-columns"><tr>${cells}</tr></table>`;
  }
  if (!belongsOn(item, ctx)) return "";
  const renderer = Object.hasOwn(LAYOUT_BLOCKS, item.type) ? LAYOUT_BLOCKS[item.type] : undefined;
  // Bank details print only on documents a customer pays from: elsewhere nothing, not even the block's space.
  if (item.type === "BankDetails" && ctx.print && !ctx.variant.showBank) return "";
  return renderer ? `<div class="l-block">${renderer(item.props && typeof item.props === "object" ? item.props : {}, ctx)}</div>` : "";
}

// ---------------------------------------------------------------------------
// Space above: a block (or every block a part expands into, tagged with the
// part's id as `spaceGroup`, parts.ts expandItemOnPage) may carry
// `spaceAbove`, in pt. It goes on the first block of its group that prints, as
// a top margin: a margin, so a page break truncates it as it does any margin.

/** The most space above a part, between sections, and a Spacer's own height (pt). */
export const SPACE_ABOVE_MAX = 300;
export const SECTION_GAP_MAX = 100;
export const SPACER_HEIGHT_MAX = 300;

/** A whole number of points within 0..max, or null when the value is not a number. */
function points(value: unknown, max: number): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(0, Math.round(value))) : null;
}

/** The space above a block or part (pt); 0 when none (absent, or not a number). */
export const spaceAboveOf = (props: Record<string, unknown> | undefined) => points(props?.spaceAbove, SPACE_ABOVE_MAX) ?? 0;
/** The space between a block's or part's sections (pt), or null: the stylesheet's own. */
export const sectionGapOf = (props: Record<string, unknown> | undefined) => points(props?.sectionGap, SECTION_GAP_MAX);

/** A printed placeholder: an option part with nothing on this document draws it, and the printed page hides it. */
const PLACEHOLDER_BLOCK = /^<div class="l-block"><div class="l-empty"[^>]*>[^<]*<\/div><\/div>$/;

/** Whether a drawn block shows anything: not nothing, and (on a printed page) not only a hidden placeholder. */
export function printsSomething(html: string, ctx: LayoutContext): boolean {
  return Boolean(html) && !(ctx.print && PLACEHOLDER_BLOCK.test(html));
}

/** A drawn block with a top margin (every block draws as an .l-block div or a row's .l-columns table). */
function withSpaceAbove(html: string, margin: string): string {
  for (const open of ['<div class="l-block">', '<table class="l-columns">']) {
    if (html.startsWith(open)) return `${open.slice(0, -1)} style="margin-top:${margin}">${html.slice(open.length)}`;
  }
  return html;
}

/**
 * Draws blocks in order (one HTML string each, "" for those that draw
 * nothing), with each group's space above on its first block that prints.
 * The margin adds to the one the block before leaves (10px under a block, 4px
 * under a row: adjoining margins collapse to the larger, so the space grows by
 * exactly the gap), or stands alone at the top. A group that prints nothing
 * drops its gap.
 */
export function renderBlockList(items: LayoutItem[], ctx: LayoutContext, depth = 0): string[] {
  const out: string[] = [];
  let before = 0;
  let gap: { group: unknown; pt: number; placed: boolean } | null = null;
  for (const item of items) {
    const props = item && typeof item === "object" && item.props && typeof item.props === "object" ? item.props : {};
    const group = typeof props.spaceGroup === "string" ? props.spaceGroup : item;
    if (!gap || gap.group !== group) {
      const pt = spaceAboveOf(props);
      gap = pt > 0 ? { group, pt, placed: false } : null;
    }
    let html = renderBlockHtml(item, ctx, depth);
    if (!html) {
      out.push("");
      continue;
    }
    if (gap && !gap.placed && printsSomething(html, ctx)) {
      html = withSpaceAbove(html, before ? `calc(${before}px + ${gap.pt}pt)` : `${gap.pt}pt`);
      gap.placed = true;
    }
    before = html.startsWith("<table") ? 4 : 10;
    out.push(html);
  }
  return out;
}

/** The vertical padding of table body cells (px): template setting rowPadding (unset = 5). */
function rowPaddingOf(settings: TemplateSettings): number {
  const value = settings.rowPadding;
  return typeof value === "number" && Number.isFinite(value) ? Math.min(ROW_PADDING_MAX, Math.max(0, Math.round(value))) : ROW_PADDING_DEFAULT;
}

/** Headings, and tables inside formatted text (richDocHtml). */
export const RICH_TEXT_CSS = `.l-rich .l-h1{font-size:1.35em;font-weight:700;margin:6px 0 4px}.l-rich .l-h2{font-size:1.15em;font-weight:700;margin:5px 0 3px}.l-rich .l-h3{font-weight:700;margin:4px 0 2px}.l-rich>p:first-child{margin-top:0}
.l-table td .l-rich>p:last-child,.l-rich-table td>p:last-child,.l-rich-table th>p:last-child,.l-rich-table .l-list:last-child{margin-bottom:0}
.l-rich-table{margin:4px 0 6px}
.l-merged .l-table{margin:0}.l-merged .l-grid+.l-grid{margin-top:-1px}
.l-merged-title{break-after:avoid}.l-merged .l-heading{padding:5px 6px}.l-merged-text tr{page-break-inside:auto}.l-merged-text .l-list:last-child,.l-merged-text .l-li:last-child p:last-child{margin-bottom:0}
`;
/** No space after the last block: where a page is just full it would print an empty one after it. */
export const NO_SPACE_AFTER_LAST_CSS = ".l-page>.l-block:last-child,.l-page>.l-columns:last-child,.l-page>.l-columns:last-child .l-block:last-child{margin-bottom:0}\n";
/** Numbers and dates that stay on one line, and long ones that may break (detailClass). */
export const DETAIL_ROWS_CSS = ".l-keep{white-space:nowrap}.l-break{overflow-wrap:anywhere}.l-break td:last-child{min-width:14ch}\n";
/** The pictures of the sections. */
export const IMAGES_CSS = `.l-images{padding-top:2px}.l-image-row{display:flex;gap:${IMAGE_GAP_MM}mm;margin:0 0 3mm;break-inside:avoid}.l-image-row:last-child{margin-bottom:0}
.l-image{min-width:0}.l-page .l-image img{display:block;max-width:none;height:auto}.l-image-name{margin-top:3px;font-size:.92em;line-height:1.3;overflow-wrap:break-word}
.l-bar:has(+.l-images),.l-heading:has(+.l-images){break-after:avoid}
`;

/** Each line of text runs the way its own first letter does: Arabic from the right, whatever stands around it. */
export const DIRECTION_CSS = ".l-page :is(div,p,td,th){unicode-bidi:plaintext}\n";
/** The totals with what explains them stay on one page, in the line table too; and the small AED amount under a line's own. */
export const TOGETHER_CSS = ".l-together,.l-table tfoot{break-inside:avoid}.l-table tfoot{display:table-row-group}.l-with-table{break-before:avoid}\n.l-base{font-size:.8em;color:#4b5563}\n";

/** Where a line item's values sit beside a longer description: template setting rowAlign (unset = the middle). */
const rowAlignOf = (settings: TemplateSettings) => ROW_ALIGNS.find((value) => value === settings.rowAlign) ?? ROW_ALIGN_DEFAULT;

/** Shared stylesheet of the blocks (editor canvas, paper view and PDF). */
export function layoutCss(settings: TemplateSettings) {
  const size = settings.fontSize === "small" ? 9.5 : settings.fontSize === "large" ? 11.5 : 10.5;
  // The font files: /fonts/pdf/… in the browser; the PDF renderer embeds them (html-templates/render.ts).
  return `
${fontFaceCss(settings.fontName)}
.l-page{font-family:${fontFamilyCss(settings.fontName)};font-size:${size}pt;color:#111827;line-height:1.4}
${blockCss(settings)}`;
}

function blockCss(settings: TemplateSettings) {
  const rowPadding = rowPaddingOf(settings);
  return `.l-page *{box-sizing:border-box}
${DIRECTION_CSS}.l-page img{display:inline-block;vertical-align:middle;max-width:100%;height:auto}
.l-block{margin:0 0 10px}
.l-columns{width:100%;border-collapse:collapse;margin:0 0 4px}
.l-columns>tbody>tr>td,.l-columns>tr>td{padding-top:0;padding-bottom:0}
${NO_SPACE_AFTER_LAST_CSS}.l-title{font-weight:700;letter-spacing:.02em}
.l-company{font-weight:700;font-size:1.25em;margin-bottom:2px}
.l-tagline{font-style:italic;margin-bottom:2px}
.l-muted{color:#4b5563}
.l-strong{font-weight:700;margin-bottom:2px}
.l-label{color:#374151;font-weight:600;white-space:nowrap;padding-right:4px}
.l-colon{padding:0 6px 0 2px;color:#6b7280}
${DETAIL_ROWS_CSS}.l-kv{border-collapse:collapse}.l-kv td{padding:1px 0;vertical-align:top}.l-kv td.l-label{padding-right:2px}.l-kv td.l-colon{padding:1px 6px 1px 4px}
.l-stack{margin-bottom:4px}
.l-bar{color:#fff;font-weight:700;padding:4px 8px;margin-bottom:4px}
.l-heading{font-weight:700;padding:2px 0;margin-bottom:4px}
.l-box{border:1px solid #9ca3af}.l-box .l-bar{margin:0}.l-pad{padding:6px 8px}
.l-table{width:100%;border-collapse:collapse}
.l-table th{padding:5px 6px;font-weight:700;font-size:.92em}
.l-table td{padding:${rowPadding}px 6px;vertical-align:top}
.l-items>tbody>tr>td{vertical-align:${rowAlignOf(settings)}}
.l-grid th,.l-grid td{border:1px solid #9ca3af}
.l-rows td{border-bottom:1px solid #d1d5db}
.l-zebra td{background:#f9fafb}
.l-table thead{display:table-header-group}.l-table tr{page-break-inside:avoid}
${TOGETHER_CSS}.l-totals{border-collapse:collapse}.l-totals td{padding:3px 6px}.l-grand td{font-weight:700;font-size:1.08em;padding-top:5px}
.l-words{margin-top:6px;padding:4px 8px;font-weight:600;text-align:center}
.l-credit-values{margin-top:6px;border-top:1px solid #d1d5db}
.l-total-note{margin-top:4px;font-size:.85em;color:#4b5563;text-align:right}
.l-section{margin-bottom:10px}
.l-terms-title{font-weight:700;text-align:center;text-decoration:underline;margin-bottom:6px}
.l-rich p{margin:0 0 3px}.l-list{margin:0 0 3px}.l-li{display:flex;gap:6px}.l-marker{flex:none;min-width:12px}
${RICH_TEXT_CSS}${IMAGES_CSS}.l-empty{color:#9ca3af;font-style:italic;border:1px dashed #d1d5db;padding:4px 6px}
.l-print .l-empty{display:none}
`;
}

/**
 * What a custom HTML template cannot draw by itself, ready to put in: the
 * sections with their tables and pictures, the terms and the formatted line
 * descriptions, as on a page but in the template's own font. `css` goes with
 * them. Each is "" when the document has none.
 */
export function htmlTemplateParts(data: DocumentTemplateData, settings: TemplateSettings) {
  const ctx: LayoutContext = { data, settings, variant: {} as DocumentTemplateVariant, print: true };
  const props = { headingStyle: "plain" };
  const part = (html: string) => (html ? `<div class="l-page" style="font:inherit;color:inherit">${html}</div>` : "");
  const placed = (placement: "above" | "below") =>
    part((data.contentSections ?? []).filter((section) => section.placement === placement).map((section) => `<div class="l-section">${contentSectionHtml(section, props, ctx)}</div>`).join(""));
  return {
    css: blockCss(settings),
    sectionsAbove: placed("above"),
    sectionsBelow: placed("below"),
    formattedTerms: part(data.termsSections?.length ? data.termsSections.map((section) => termsHtml(section, props, ctx)).join("") : lines(data.terms)),
    descriptions: data.lines.map((line) => part(line.descriptionRich ? richDocHtml(line.descriptionRich, tableStyle(props, ctx)) : lines(line.description))),
  };
}

// ---------------------------------------------------------------------------
// The page: margins, letterhead (header/footer images, background, pre-printed paper), page numbers, watermark

type FrameImage = { src: string; heightPt: number };

const round = (value: number) => Math.round(value * 100) / 100;

/** A full-width header or footer image with its printed height; null when it is missing or unreadable. */
function frameImage(value: unknown): FrameImage | null {
  const src = safeImage(value);
  const size = src ? imageSize(value) : null;
  if (!src || !size) return null;
  return { src, heightPt: Math.min(round((A4_WIDTH_PT * size.height) / size.width), MAX_FRAME_IMAGE_PT) };
}

const margin = (value: unknown, max: number) => (typeof value === "number" && Number.isFinite(value) ? Math.min(Math.max(value, 0), max) : 40);

/** What a page has left for the document between its margins, header and footer. */
function contentHeightMm(settings: TemplateSettings) {
  const { top, bottom, headerSpace, footerSpace, pageNumbers } = pageFrame(settings);
  return ((A4_HEIGHT_PT - top - bottom - headerSpace - footerSpace - (pageNumbers ? PAGE_NUMBER_STRIP_PT : 0)) * 25.4) / 72;
}

/** What the page draws around the blocks, worked out once from the settings. */
export function pageFrame(settings: TemplateSettings) {
  const mode = settings.letterheadMode ?? "digital";
  let header = mode === "images" ? frameImage(settings.headerImageUrl) : null;
  let footer = mode === "images" ? frameImage(settings.footerImageUrl) : null;
  const background = mode === "background" && frameImage(settings.letterheadBackgroundUrl) ? safeImage(settings.letterheadBackgroundUrl) : "";
  const pageNumbers = settings.showPageNumbers === true;
  const repeat = settings.imagesRepeat === "first-last" ? "first-last" : "every-page";
  // Overlap: the images sit behind the text, which starts at the margins.
  const overlap = settings.imagesSpace === "overlap";
  let top = margin(settings.marginTop, 300);
  let bottom = margin(settings.marginBottom, 300);
  const left = margin(settings.marginLeft, 150);
  const right = margin(settings.marginRight, 150);
  // Margins and images never leave less than MIN_CONTENT_PT of a page for the document.
  const room = A4_HEIGHT_PT - (pageNumbers ? PAGE_NUMBER_STRIP_PT : 0) - MIN_CONTENT_PT;
  const used = top + bottom + (overlap ? 0 : (header?.heightPt ?? 0) + (footer?.heightPt ?? 0));
  if (used > room) {
    const scale = room / used;
    top = round(top * scale);
    bottom = round(bottom * scale);
    if (header) header = { ...header, heightPt: round(header.heightPt * scale) };
    if (footer) footer = { ...footer, heightPt: round(footer.heightPt * scale) };
  }
  /** The page height kept clear of each image (0 when text may run over it). */
  const headerSpace = overlap ? 0 : (header?.heightPt ?? 0);
  const footerSpace = overlap ? 0 : (footer?.heightPt ?? 0);
  return { mode, header, footer, background, pageNumbers, repeat, overlap, headerSpace, footerSpace, top, bottom, left, right } as const;
}

const imageCss = "display:block;width:100%;height:100%;object-fit:contain";

/**
 * Marks where the footer part starts on a printed page (parts.ts expands the
 * footer with it first); it draws nothing. Spare space "above the footer"
 * goes there.
 */
export const FOOTER_START = "FooterStart";

/** Whether any of these blocks is, or holds, one of this type that prints (rows, as deep as they print). */
function holdsBlock(items: LayoutItem[], type: string, depth = 0): boolean {
  return items.some((item) => {
    if (isHidden(item)) return false;
    if (item.type === type) return true;
    if (!ROW_TYPES.has(item.type) || depth >= MAX_NESTING) return false;
    return COLUMN_SLOTS.some((slot) => holdsBlock(layoutItems(item.props[slot]), type, depth + 1));
  });
}

/**
 * The page a statement or report prints: its table is always there, above the
 * footer when the template hides the lines. A report also always says what it
 * is and for when, whatever the template hides.
 */
function ownItems(items: LayoutItem[], data: DocumentTemplateData): LayoutItem[] {
  const page = holdsBlock(items, "LineItems") ? items : (() => {
    const footer = items.findIndex((item) => item.type === FOOTER_START);
    const at = footer < 0 ? items.length : footer;
    return [...items.slice(0, at), block("LineItems", { borders: "rows" }), ...items.slice(at)];
  })();
  if (!data.report) return page;
  const missing = ["DocumentTitle", "DocumentDetails"].filter((type) => !holdsBlock(page, type));
  return [...missing.map((type) => block(type)), ...page];
}

/**
 * Where a page's spare space goes (template setting pageFill), as an index
 * into its printed blocks: "lines", the first line items table, when it is a
 * block of its own (inside columns it cannot stretch: above the footer
 * instead); "footer", the start of the footer (or a last footer row).
 * Null: none (nowhere to put it, or not asked for).
 */
function pageFillPlan(items: LayoutItem[], settings: TemplateSettings): { mode: "lines" | "footer"; index: number } | null {
  if (settings.pageFill !== "lines" && settings.pageFill !== "footer") return null;
  if (settings.pageFill === "lines") {
    const index = items.findIndex((item) => holdsBlock([item], "LineItems"));
    if (index >= 0 && items[index].type === "LineItems") return { mode: "lines", index };
  }
  const marker = items.findIndex((item) => item.type === FOOTER_START);
  const last = items.length - 1;
  const index = marker >= 0 ? marker : last >= 0 && items[last].type === "FooterRow" && !isHidden(items[last]) ? last : -1;
  return index > 0 ? { mode: "footer", index } : null;
}

/**
 * The blocks with their spare space: those above it, the line table that
 * stretches (or an empty gap), and those below, each group in an element of
 * its own so the blocks keep the spacing they print with (withoutPageFill
 * takes the groups out again).
 */
function filledBody(items: LayoutItem[], ctx: LayoutContext, plan: { mode: "lines" | "footer"; index: number }) {
  // Drawn as one list, so every block (and its space above) is exactly what it is without the fill.
  const list = plan.mode === "lines" ? items.map((item, index) => (index === plan.index ? { ...item, props: { ...item.props, fillRow: true } } : item)) : items;
  const drawn = renderBlockList(list, ctx);
  const draw = (from: number, to?: number) => drawn.slice(from, to).join("");
  if (plan.mode === "footer") return `<l-fill-top>${draw(0, plan.index)}</l-fill-top><l-fill-gap></l-fill-gap><l-fill-bottom>${draw(plan.index)}</l-fill-bottom>`;
  return `<l-fill-top>${draw(0, plan.index)}</l-fill-top><l-fill-grow>${drawn[plan.index]}</l-fill-grow><l-fill-bottom>${draw(plan.index + 1)}</l-fill-bottom>`;
}

/** The spare-space rules: the sheet or frame a column at least a page tall (`container`), the page in it (`page`) taking what its blocks leave. */
function pageFillCss(container: string, page: string) {
  return `${PAGE_FILL_STYLE}${container}${page}{flex:1 0 auto;display:flex;flex-direction:column}l-fill-top,l-fill-bottom{display:block}l-fill-gap{display:block;flex:1 0 auto}l-fill-grow{display:flex;flex-direction:column;flex:1 0 auto}l-fill-grow>.l-block{flex:1 0 auto;display:flex;flex-direction:column}l-fill-grow>.l-block>table{flex:1 0 auto}.l-fill>td{height:100%;padding:0}</style>`;
}

/**
 * A complete HTML document for one document on one template.
 *
 * Printed (default): A4 pages with no printer margins (`@page{margin:0}`,
 * page.pdf with preferCSSPageSize); the template margins are the padding of
 * `.l-frame`, cloned onto every page. Header/footer images on every page are
 * fixed (Chromium repeats fixed elements on each page); "first page header,
 * last page footer" puts the header in the flow and the footer on the last
 * page (see placeLastPageFooter). A background image is the page's own background.
 *
 * On screen (`pagePadding`): one A4-wide sheet, at least one page tall, with
 * the header image at the top, the footer image at the bottom and the
 * background repeated every page height.
 */
/** What a PDF reader shows as the name of the file: "Tax invoice INV-0049", "Statement of account Palm Court". */
export function pdfTitle(data: Partial<Pick<DocumentTemplateData, "invoiceTitle" | "invoiceNumber" | "customerName">>, title = data.invoiceTitle ?? "") {
  // The page prints it in capitals.
  const name = title === title.toUpperCase() ? (title.charAt(0) + title.slice(1).toLowerCase()).replace(/\bvat\b/gi, "VAT") : title;
  return [name, data.invoiceNumber || data.customerName].filter(Boolean).join(" ").trim();
}

export function renderLayoutDocument(layout: LayoutData, ctx: LayoutContext, options: { forPrint?: boolean; pagePadding?: boolean } = {}): string {
  const printed = options.forPrint === false ? ctx : { ...ctx, print: true };
  const ownTables = Boolean(ctx.data.statement || ctx.data.report);
  const items = ownTables ? ownItems(layoutItems(layout?.content), ctx.data) : layoutItems(layout?.content);
  // A statement's or report's table does not stretch: its spare space goes above the footer.
  const fill = pageFillPlan(items, ownTables && ctx.settings.pageFill === "lines" ? { ...ctx.settings, pageFill: "footer" } : ctx.settings);
  const body = fill ? filledBody(items, printed, fill) : renderBlockList(items, printed).join("");
  const frame = pageFrame(ctx.settings);
  const { header, footer } = frame;
  const pageClass = `l-page${options.forPrint === false ? "" : " l-print"}`;
  // Draft, void, superseded… or the template's own watermark text; a trial account's always says TRIAL.
  const watermarkText = documentWatermark(ctx.data.status, ownTables ? "" : ctx.settings.watermarkText, ctx.data.trial);
  // In the template's own font (embedded in the PDF), not a system fallback.
  const watermark = watermarkText ? watermarkOverlayHtml(watermarkText, fontFamilyCss(ctx.settings.fontName)) : "";
  const head = (css: string, fillCss = "") => `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(pdfTitle(ctx.data, ctx.variant.title))}</title><style>${layoutCss(ctx.settings)}${css}</style>${fill ? fillCss : ""}</head>`;
  const image = (item: FrameImage) => `<img src="${item.src}" alt="" style="${imageCss}">`;

  if (options.pagePadding) {
    const css = `
html,body{margin:0;background:#fff}
.l-sheet{position:relative;min-height:297mm;box-sizing:border-box${frame.background ? `;background:url("${frame.background}") center top/100% 297mm repeat-y` : ""}}
.l-sheet-head{height:${header?.heightPt ?? 0}pt${frame.overlap ? ";position:absolute;top:0;left:0;right:0" : ""}}
.l-sheet-foot{position:absolute;left:0;right:0;bottom:0;height:${footer?.heightPt ?? 0}pt}
.l-sheet>.l-page{position:relative;z-index:1}`;
    const padding = `padding:${frame.top}pt ${frame.right}pt ${round(frame.bottom + frame.footerSpace)}pt ${frame.left}pt`;
    // Spare space: the sheet is a column at least a page tall; the page in it takes what the blocks leave.
    const sheetFill = pageFillCss(".l-sheet{display:flex;flex-direction:column}", ".l-sheet>.l-page");
    return `${head(css, sheetFill)}<body><div class="l-sheet">${header ? `<div class="l-sheet-head">${image(header)}</div>` : ""}<div class="${pageClass}" style="${padding}">${body}</div>${footer ? `<div class="l-sheet-foot">${image(footer)}</div>` : ""}</div>${watermark}</body></html>`;
  }

  const everyPage = frame.repeat === "every-page";
  const padTop = round(frame.top + (everyPage ? frame.headerSpace : 0));
  const padBottom = round(frame.bottom + (everyPage ? frame.footerSpace : 0));
  const font = fontFamilyCss(ctx.settings.fontName);
  const pageRule = [
    "size:A4",
    frame.pageNumbers ? `margin:0 0 ${PAGE_NUMBER_STRIP_PT}pt 0` : "margin:0",
    frame.background ? `background:url("${frame.background}") 0 0/100% 100% no-repeat` : "",
  ].filter(Boolean).join(";");
  const pageNumbers = frame.pageNumbers
    ? `@bottom-right{content:"Page " counter(page) " of " counter(pages);font:7.5pt ${font};color:#6b7280;padding-right:${frame.right}pt;vertical-align:top}`
    : "";
  const css = `
@page{${pageRule};${pageNumbers}}
html,body{margin:0;background:transparent}
.l-frame{position:relative;z-index:1;padding:${padTop}pt ${frame.right}pt ${padBottom}pt ${frame.left}pt;-webkit-box-decoration-break:clone;box-decoration-break:clone}
.l-fixed-head{position:fixed;top:0;left:0;right:0;height:${header?.heightPt ?? 0}pt}
.l-fixed-foot{position:fixed;bottom:0;left:0;right:0;height:${footer?.heightPt ?? 0}pt}
.l-first-head{height:${header?.heightPt ?? 0}pt;margin:-${frame.top}pt -${frame.right}pt ${frame.top}pt -${frame.left}pt}
.l-first-head-behind{position:absolute;top:0;left:0;right:0;z-index:0;height:${header?.heightPt ?? 0}pt}
.l-last-spacer{height:${frame.footerSpace}pt}
.l-last-foot{position:absolute;left:0;right:0;height:${footer?.heightPt ?? 0}pt${frame.overlap ? ";z-index:-1" : ""}}`;

  const fixed = everyPage
    ? `${header ? `<div class="l-fixed-head">${image(header)}</div>` : ""}${footer ? `<div class="l-fixed-foot">${image(footer)}</div>` : ""}`
    : "";
  const firstHead = !everyPage && header && !frame.overlap ? `<div class="l-first-head">${image(header)}</div>` : "";
  // Overlap: page 1's header image sits behind the text, at the top of the first page.
  const firstHeadBehind = !everyPage && header && frame.overlap ? `<div class="l-first-head-behind">${image(header)}</div>` : "";
  // The last-page footer: a spacer of its height ends the document, so nothing ever runs under it.
  const lastFoot = !everyPage && footer
    ? `<div class="l-last-spacer"></div><div class="l-last-foot" data-last-page-footer="${footer.heightPt}" style="${LAST_PAGE_FOOTER}">${image(footer)}</div>`
    : "";
  // Spare space: the frame is a column one page tall (a point short, so a page that only just fits never gains one).
  const pageHeight = A4_HEIGHT_PT - (frame.pageNumbers ? PAGE_NUMBER_STRIP_PT : 0);
  const frameFill = pageFillCss(`.l-frame{display:flex;flex-direction:column;box-sizing:border-box;min-height:${round(pageHeight - 1)}pt}`, ".l-frame>.l-page");
  return `${head(css, frameFill)}<body${frame.pageNumbers ? " data-page-numbers" : ""}>${fixed}${firstHeadBehind}<div class="l-frame">${firstHead}<div class="${pageClass}">${body}</div>${lastFoot}</div>${watermark}</body></html>`;
}

/** Parses a stored layout (unusable items dropped); anything unusable becomes the starting layout. */
export function parseLayout(value: unknown): LayoutData {
  if (value && typeof value === "object" && Array.isArray((value as LayoutData).content)) {
    const layout = value as LayoutData;
    const content = layoutItems(layout.content);
    return content.length === layout.content.length && content.every((item, index) => item === layout.content[index]) ? layout : { ...layout, content };
  }
  return STARTING_LAYOUT;
}

let idCounter = 0;
/**
 * A block. `id`: its id when it is stored (derived from its part's id, so it
 * never collides across sessions); without one it gets a passing id, good
 * only for drawing (expanded parts).
 */
export const block = (type: string, props: Record<string, unknown> = {}, id?: string): LayoutItem => ({ type, props: { id: id ?? `${type}-${++idCounter}`, ...props } });

/** A page of plain blocks (logo | title | details, party boxes, lines, totals, terms): what an unusable stored page prints as. */
export const STARTING_LAYOUT: LayoutData = {
  root: { props: {} },
  content: [
    block(
      "HeaderRow",
      {
        columns: 3,
        split: "equal",
        gap: "medium",
        verticalAlign: "top",
        column1: [block("Logo", { size: "medium", align: "left" }, "start-logo"), block("CompanyDetails", { showName: true, showAddress: true, showContact: true, showTrn: true, align: "left" }, "start-company")],
        column2: [block("DocumentTitle", { align: "center", size: "medium", color: "accent" }, "start-title")],
        column3: [block("DocumentDetails", { align: "right", labelStyle: "table", numberLabel: "Number", dateLabel: "Date", revisedLabel: "Revised", dueLabel: "Due date" }, "start-details")],
      },
      "start-header",
    ),
    block(
      "DetailsRow",
      {
        columns: 2,
        split: "equal",
        gap: "medium",
        verticalAlign: "top",
        column1: [block("Party", { headingStyle: "bar", box: "border", labelStyle: "table", showAddress: true, showEmail: true, showPhone: true, showTrn: true }, "start-party")],
        column2: [block("CustomFields", { labelStyle: "table" }, "start-fields")],
      },
      "start-parties",
    ),
    block("Subject", { style: "bar" }, "start-subject"),
    block("Sections", { placement: "above", borders: "grid", headingStyle: "bar" }, "start-sections-above"),
    block("LineItems", { borders: "grid", numbered: true, showUnit: true, zebra: false }, "start-lines"),
    block("Totals", { width: "half", showInWords: true, wordsStyle: "bar" }, "start-totals"),
    block("Sections", { placement: "below", borders: "grid", headingStyle: "bar" }, "start-sections-below"),
    block("Terms", { title: "TERMS & CONDITIONS", headingStyle: "bar" }, "start-terms"),
    block(
      "FooterRow",
      {
        columns: 2,
        split: "equal",
        gap: "medium",
        verticalAlign: "bottom",
        column1: [block("Text", { text: "", align: "left" }, "start-footer-text")],
        column2: [block("Signature", { align: "right" }, "start-signature")],
      },
      "start-footer",
    ),
  ],
};

/**
 * Layout templates ("Blocks (beta)" in the app): a page built from blocks in rows and
 * columns, edited with Puck (see layout-editor.tsx). This module turns a
 * layout plus one document's data into HTML: the same functions draw each
 * block in the editor canvas and in the printed PDF (through Chromium), so
 * what is edited is what prints.
 *
 * Plain functions over plain data (no React rendering on the server). Every
 * value from the document is escaped; images are data: URLs only.
 */
import { BULLET_GLYPHS, bulletStyleOf, type RichBlock, type RichDoc, type RichInline } from "@/modules/document-sections/rich-text";
import { resolveColumnWidths, tableTotalRow, type ContentSection, type DocumentTermsSection } from "@/modules/document-sections/sections";
import type { TemplateSettings } from "../template-settings";
import type { DocumentTemplateData, DocumentTemplateVariant } from "../types";
import { documentWatermark, watermarkOverlayHtml } from "../document-watermark";

/** What a block draws from: the document, its labels, and the template's look. */
export type LayoutContext = {
  data: DocumentTemplateData;
  variant: DocumentTemplateVariant;
  settings: TemplateSettings;
};

/** One block as Puck stores it: a type and its props (slot props hold nested blocks). */
export type LayoutItem = { type: string; props: Record<string, unknown> & { id?: string } };
export type LayoutData = { content: LayoutItem[]; root?: { props?: Record<string, unknown> } };

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const lines = (value: string | undefined) => escapeHtml(value).replace(/\r?\n/g, "<br>");
const safeColor = (value: unknown, fallback: string) => (typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value) ? value : fallback);
/** Only a whole base64 image data URL (nothing after the data), escaped for an attribute. */
const safeImage = (value: unknown) =>
  typeof value === "string" && /^data:image\/(png|jpe?g|gif|webp|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/i.test(value) ? escapeHtml(value) : "";
const str = (value: unknown, fallback = "") => (typeof value === "string" ? value : fallback);
const bool = (value: unknown, fallback = true) => (typeof value === "boolean" ? value : fallback);
const align = (value: unknown) => (value === "center" || value === "right" ? value : "left");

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

/** Label/value rows: "Label : value" in a table, or label above value. */
function labelRows(rows: [string, string | undefined][], style: unknown) {
  const present = rows.filter(([, value]) => value);
  if (!present.length) return "";
  if (style === "stacked") {
    return present.map(([label, value]) => `<div class="l-stack"><div class="l-label">${escapeHtml(label)}</div><div>${lines(value)}</div></div>`).join("");
  }
  return `<table class="l-kv">${present
    .map(([label, value]) => `<tr><td class="l-label">${escapeHtml(label)}</td><td class="l-colon">:</td><td>${lines(value)}</td></tr>`)
    .join("")}</table>`;
}

function richInline(nodes: RichInline[] | undefined) {
  return (nodes ?? [])
    .map((node) => {
      if (node.type === "hardBreak") return "<br>";
      let text = escapeHtml(node.text);
      for (const mark of node.marks ?? []) {
        if (mark.type === "bold") text = `<strong>${text}</strong>`;
        else if (mark.type === "underline") text = `<u>${text}</u>`;
        else if (mark.type === "accent") text = `<span style="color:#dc2626">${text}</span>`;
      }
      return text;
    })
    .join("");
}

function richBlocks(blocks: RichBlock[]): string {
  return blocks
    .map((block) => {
      if (block.type === "paragraph") return `<p>${richInline(block.content) || "&nbsp;"}</p>`;
      const ordered = block.type === "orderedList";
      const glyph = BULLET_GLYPHS[bulletStyleOf(block)];
      return `<div class="l-list">${block.content
        .map((item, index) => `<div class="l-li"><span class="l-marker">${ordered ? `${index + 1}.` : escapeHtml(glyph)}</span><div>${richBlocks(item.content)}</div></div>`)
        .join("")}</div>`;
    })
    .join("");
}

function richDocHtml(doc: RichDoc | null | undefined) {
  return doc ? `<div class="l-rich">${richBlocks(doc.content)}</div>` : "";
}

// ---------------------------------------------------------------------------
// Blocks

type BlockRenderer = (props: Record<string, unknown>, ctx: LayoutContext) => string;

const logo: BlockRenderer = (props, ctx) => {
  const src = safeImage(ctx.settings.logoUrl) || safeImage(ctx.data.logoUrl);
  const height = props.size === "small" ? 40 : props.size === "large" ? 96 : 64;
  if (!src) return `<div class="l-empty" style="text-align:${align(props.align)}">Logo</div>`;
  return `<div style="text-align:${align(props.align)}"><img src="${src}" alt="" style="max-height:${height}px;max-width:100%"></div>`;
};

const companyDetails: BlockRenderer = (props, ctx) => {
  const { data } = ctx;
  const parts = [
    bool(props.showName) ? `<div class="l-company" style="color:${accent(ctx)}">${escapeHtml(data.companyName)}</div>` : "",
    bool(props.showAddress) && data.companyAddress ? `<div>${lines(data.companyAddress)}</div>` : "",
    bool(props.showContact) && (data.companyPhone || data.companyEmail)
      ? `<div>${[data.companyPhone, data.companyEmail, data.companyWebsite].filter(Boolean).map(escapeHtml).join(" · ")}</div>`
      : "",
    bool(props.showTrn) && data.sellerTrn ? `<div>TRN: ${escapeHtml(data.sellerTrn)}</div>` : "",
  ];
  return `<div class="l-muted" style="text-align:${align(props.align)}">${parts.join("")}</div>`;
};

/** Our details as a box (heading bar with our name, then label : value rows), beside the customer box. */
const companyBox: BlockRenderer = (props, ctx) => {
  const { data } = ctx;
  const color = safeColor(props.color, accent(ctx));
  const rows: [string, string | undefined][] = [
    ["Address", data.companyAddress],
    ["Phone", data.companyPhone],
    ["E-mail", data.companyEmail],
    ["TRN", data.sellerTrn],
  ];
  const boxed = props.box !== "none";
  return `<div class="${boxed ? "l-box" : ""}">${heading(data.companyName, props.headingStyle ?? "bar", color)}<div class="${boxed ? "l-pad" : ""}">${labelRows(rows, props.labelStyle)}</div></div>`;
};

const documentTitle: BlockRenderer = (props, ctx) => {
  const size = props.size === "small" ? 16 : props.size === "large" ? 28 : 22;
  const color = props.color === "text" ? "#111827" : accent(ctx);
  const text = str(props.text).trim() || ctx.variant.title;
  const note = ctx.data.titleNote ? `<div style="text-align:${align(props.align)};font-size:11px;color:#6b7280;margin-top:2px">${escapeHtml(ctx.data.titleNote)}</div>` : "";
  return `<div class="l-title" style="text-align:${align(props.align)};font-size:${size}px;color:${color}">${escapeHtml(text)}</div>${note}`;
};

const documentDetails: BlockRenderer = (props, ctx) => {
  const { data } = ctx;
  const due = ctx.variant.showDueDate ? data.dueDate?.replace(/^Due:\s*/i, "") : undefined;
  const rows: [string, string | undefined][] = [
    [str(props.numberLabel, "Number"), data.invoiceNumber],
    [str(props.dateLabel, "Date"), data.invoiceDate],
    ...(data.revisedDate ? ([[str(props.revisedLabel, "Revised"), data.revisedDate]] as [string, string][]) : []),
    ...(due ? ([[str(props.dueLabel, "Due date"), due]] as [string, string][]) : []),
    ...((data.references ?? []).map((entry) => [entry.label, entry.value]) as [string, string][]),
    ...(bool(props.showSellerTrn, false) && data.sellerTrn ? ([["TRN", data.sellerTrn]] as [string, string][]) : []),
  ];
  return `<div style="display:flex;justify-content:${align(props.align) === "right" ? "flex-end" : align(props.align) === "center" ? "center" : "flex-start"}"><div>${labelRows(rows, props.labelStyle)}</div></div>`;
};

const party: BlockRenderer = (props, ctx) => {
  const { data } = ctx;
  const color = safeColor(props.color, accent(ctx));
  const title = str(props.title).trim() || ctx.variant.partyLabel;
  const rows: [string, string | undefined][] = [
    ["Address", bool(props.showAddress) ? data.customerAddress : undefined],
    ["E-mail", bool(props.showEmail) ? data.customerEmail : undefined],
    ["Phone", bool(props.showPhone) ? data.customerPhone : undefined],
    ["TRN", bool(props.showTrn) && ctx.variant.showBuyerTrn ? data.customerTrn : undefined],
  ];
  const boxed = props.box === "border";
  return `<div class="${boxed ? "l-box" : ""}">${heading(title, props.headingStyle ?? "bar", color)}<div class="${boxed ? "l-pad" : ""}"><div class="l-strong">${escapeHtml(data.customerName)}</div>${labelRows(rows, props.labelStyle)}</div></div>`;
};

/** Where to pay: always the bank account from Banking → Accounts (bank-details.ts), plus the template's payment note. */
const bankDetails: BlockRenderer = (props, ctx) => {
  const bank = ctx.data.bank;
  const note = str(ctx.settings.paymentInstructions).trim();
  if (!bank && !note) return `<div class="l-empty">Bank details (add a bank account with an IBAN in Banking → Accounts)</div>`;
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
  return `<div class="l-subject" style="${filled ? "background:#e5e7eb;padding:5px 8px" : ""}"><strong>${escapeHtml(label)}:</strong> ${escapeHtml(ctx.data.subject)}</div>`;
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

const lineItems: BlockRenderer = (props, ctx) => {
  const { data, variant, settings } = ctx;
  const style = tableStyle(props, ctx);
  const showTax = variant.showTax && settings.showTaxColumn && data.lines.some((line) => line.tax);
  const showDiscount = settings.showDiscountColumn && data.lines.some((line) => line.discount);
  const numbered = bool(props.numbered);
  const cols: { label: string; align: "left" | "right" | "center"; width?: string; cell: (line: DocumentTemplateData["lines"][number], index: number) => string }[] = [
    ...(numbered ? [{ label: "#", align: "center" as const, width: "28px", cell: (_l: unknown, index: number) => String(index + 1) }] : []),
    {
      label: settings.customDescriptionLabel || "Description",
      align: "left",
      cell: (line) => `${lines(line.description)}${line.note ? `<div class="l-muted">${lines(line.note)}</div>` : ""}${(line.customFields ?? []).map((f) => `<div class="l-muted">${escapeHtml(f.name)}: ${escapeHtml(f.value)}</div>`).join("")}`,
    },
    { label: settings.customQuantityLabel || "Qty", align: "right", width: "60px", cell: (line) => escapeHtml(line.quantity) },
    ...(bool(props.showUnit) && data.lines.some((line) => line.unit) ? [{ label: "Unit", align: "center" as const, width: "50px", cell: (line: DocumentTemplateData["lines"][number]) => escapeHtml(line.unit) }] : []),
    { label: settings.customUnitPriceLabel || "Unit price", align: "right", width: "90px", cell: (line) => escapeHtml(line.unitPrice) },
    ...(showDiscount ? [{ label: settings.customDiscountLabel || "Discount", align: "right" as const, width: "70px", cell: (line: DocumentTemplateData["lines"][number]) => escapeHtml(line.discount) }] : []),
    ...(showTax ? [{ label: settings.customTaxLabel || "Tax", align: "right" as const, width: "80px", cell: (line: DocumentTemplateData["lines"][number]) => escapeHtml(line.tax) }] : []),
    { label: settings.customAmountLabel || "Amount", align: "right", width: "100px", cell: (line) => escapeHtml(line.amount) },
  ];
  const headRow = cols
    .map((col) => `<th style="background:${style.head};color:${style.headText};text-align:${col.align}${col.width ? `;width:${col.width}` : ""}">${escapeHtml(col.label)}</th>`)
    .join("");
  const body = data.lines
    .map((line, index) => `<tr${style.zebra && index % 2 ? ' class="l-zebra"' : ""}>${cols.map((col) => `<td style="text-align:${col.align}">${col.cell(line, index)}</td>`).join("")}</tr>`)
    .join("");
  // Totals inside the table, under the amount column (as on many printed tax invoices).
  const foot = props.totalsInTable
    ? `<tfoot>${totalRows(props, ctx)
        .map(([label, value, strong]) => `<tr class="${strong ? "l-grand" : ""}"><td colspan="${cols.length - 1}" style="text-align:right;font-weight:${strong ? 700 : 600}">${escapeHtml(label)}</td><td style="text-align:right">${escapeHtml(value)}</td></tr>`)
        .join("")}</tfoot>`
    : "";
  return `<table class="${tableClass(style.borders)}"><thead><tr>${headRow}</tr></thead><tbody>${body}</tbody>${foot}</table>`;
};

/** Subtotal, discount, VAT and total rows ([label, value, isGrandTotal]). */
function totalRows(props: Record<string, unknown>, ctx: LayoutContext): [string, string, boolean][] {
  const { data, variant } = ctx;
  const rows: [string, string | undefined, boolean][] = [
    ...(data.onlyExtraTotals ? [] : ([
      [str(props.subtotalLabel).trim() || "Subtotal", data.subtotal, false],
      ...(data.discount ? ([[data.discountLabel || "Discount", `-${data.discount}`, false], ["Taxable amount", data.taxableAmount, false]] as [string, string, boolean][]) : []),
      ...(variant.showTax ? ([[str(props.taxLabel).trim() || "VAT", data.tax, false]] as [string, string, boolean][]) : []),
      [str(props.totalLabel).trim() || variant.totalLabel, data.total, true],
    ] as [string, string | undefined, boolean][])),
    ...(data.extraTotals ?? []).map((row) => [row.label, row.value, Boolean(row.strong)] as [string, string, boolean]),
  ];
  return rows.filter((row): row is [string, string, boolean] => Boolean(row[1]));
}

function wordsBand(props: Record<string, unknown>, ctx: LayoutContext) {
  const color = accent(ctx);
  return bool(props.showInWords) && ctx.data.totalInWords
    ? `<div class="l-words" style="background:${props.wordsStyle === "bar" ? color : "#f3f4f6"};color:${props.wordsStyle === "bar" ? "#fff" : "#111827"}">${escapeHtml(ctx.data.totalInWords)}</div>`
    : "";
}

const totals: BlockRenderer = (props, ctx) => {
  const color = accent(ctx);
  // Totals printed inside the line items table: only the amount in words is left here.
  if (props.inTable) return wordsBand(props, ctx);
  const rows = totalRows(props, ctx);
  const width = props.width === "full" ? "100%" : "50%";
  const table = `<table class="l-totals" style="width:${width};margin-left:auto">${rows
    .map(([label, value, strong]) => `<tr class="${strong ? "l-grand" : ""}" style="${strong ? `color:${color};border-top:1.5px solid ${color}` : ""}"><td>${escapeHtml(label)}</td><td style="text-align:right">${escapeHtml(value)}</td></tr>`)
    .join("")}</table>`;
  return `${heading(str(props.title), "bar", color)}${table}${wordsBand(props, ctx)}`;
};

function contentSectionHtml(section: ContentSection, props: Record<string, unknown>, ctx: LayoutContext) {
  const style = tableStyle(props, ctx);
  const title = section.title ? heading(section.title, props.headingStyle ?? "bar", style.head) : "";
  if (section.kind === "text") {
    if (section.showAsTable) {
      return `${title}<table class="${tableClass(style.borders)}"><tbody><tr>${section.numberRows ? '<td style="width:28px;text-align:center">1</td>' : ""}<td>${richDocHtml(section.body)}</td></tr></tbody></table>`;
    }
    return `${title}${richDocHtml(section.body)}`;
  }
  const widths = resolveColumnWidths(section);
  const total = section.totalRow ? tableTotalRow(section) : null;
  const head = `${section.numberRows ? `<th style="background:${style.head};color:${style.headText};width:${widths.numberColumn}%">#</th>` : ""}${section.columns
    .map((col, i) => `<th style="background:${style.head};color:${style.headText};text-align:${col.align};width:${widths.columns[i]}%">${escapeHtml(col.label)}</th>`)
    .join("")}`;
  const body = section.rows
    .map((row, index) => `<tr${style.zebra && index % 2 ? ' class="l-zebra"' : ""}>${section.numberRows ? `<td style="text-align:center">${index + 1}</td>` : ""}${section.columns.map((col, i) => `<td style="text-align:${col.align}">${lines(row.cells[i])}</td>`).join("")}</tr>`)
    .join("");
  const totalRow = total
    ? `<tr class="l-grand">${section.numberRows ? `<td>${total.label === "number" ? "Total" : ""}</td>` : ""}${total.cells.map((cell, i) => `<td style="text-align:${section.columns[i]?.align ?? "left"}">${i === total.label ? "Total" : escapeHtml(cell)}</td>`).join("")}</tr>`
    : "";
  return `${title}<table class="${tableClass(style.borders)}"><thead><tr>${head}</tr></thead><tbody>${body}${totalRow}</tbody></table>`;
}

const sections: BlockRenderer = (props, ctx) => {
  const placement = props.placement === "below" ? "below" : "above";
  const list = (ctx.data.contentSections ?? []).filter((section) => section.placement === placement);
  if (!list.length) return `<div class="l-empty">Sections ${placement} the lines (none on this document)</div>`;
  return list.map((section) => `<div class="l-section">${contentSectionHtml(section, props, ctx)}</div>`).join("");
};

function termsHtml(section: DocumentTermsSection, props: Record<string, unknown>) {
  const color = safeColor(props.headingColor, "#e5e7eb");
  const dark = color.toLowerCase() !== "#e5e7eb";
  const title = props.headingStyle === "plain"
    ? `<div class="l-heading">${escapeHtml(section.title)}</div>`
    : `<div class="l-bar" style="background:${color};color:${dark ? "#fff" : "#111827"}">${escapeHtml(section.title)}</div>`;
  return `<div class="l-section">${section.title ? title : ""}${richDocHtml(section.body)}</div>`;
}

const terms: BlockRenderer = (props, ctx) => {
  const list = ctx.data.termsSections ?? [];
  const heading = str(props.title).trim();
  if (!list.length && !ctx.data.terms) return `<div class="l-empty">Terms and conditions (none on this document)</div>`;
  const body = list.length ? list.map((section) => termsHtml(section, props)).join("") : `<div>${lines(ctx.data.terms)}</div>`;
  return `${heading ? `<div class="l-terms-title">${escapeHtml(heading)}</div>` : ""}${body}`;
};

const customFields: BlockRenderer = (props, ctx) => {
  const fields = ctx.data.customFields ?? [];
  if (!fields.length) return `<div class="l-empty">Custom fields (none on this document)</div>`;
  return labelRows(fields.map((field) => [field.name, field.value]), props.labelStyle);
};

const text: BlockRenderer = (props) => {
  const value = str(props.text);
  if (!value.trim()) return `<div class="l-empty">Text</div>`;
  const weight = props.bold ? "font-weight:700;" : "";
  const boxed = props.boxed ? "border:1px solid #d1d5db;border-radius:4px;padding:8px 10px;" : "";
  return `<div style="text-align:${align(props.align)};${weight}${boxed}">${lines(value)}</div>`;
};

const signature: BlockRenderer = (props, ctx) => {
  const image = safeImage(ctx.settings.signatureImageUrl);
  const label = str(props.label).trim() || ctx.settings.signatureLabel || "Authorized Signatory";
  return `<div style="text-align:${align(props.align)}"><div style="height:56px">${image ? `<img src="${image}" alt="" style="max-height:56px">` : ""}</div><div style="display:inline-block;min-width:180px;border-top:1px solid #6b7280;padding-top:4px">${escapeHtml(label)}</div></div>`;
};

const spacer: BlockRenderer = (props) => {
  const height = props.size === "small" ? 8 : props.size === "large" ? 32 : 16;
  return props.line ? `<div style="height:${height / 2}px"></div><hr style="border:0;border-top:1px solid #d1d5db;margin:0"><div style="height:${height / 2}px"></div>` : `<div style="height:${height}px"></div>`;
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

/** Draws one block (Columns recursively); unknown types draw nothing. */
export function renderBlockHtml(item: LayoutItem, ctx: LayoutContext): string {
  if (ROW_TYPES.has(item.type)) {
    const props = item.props ?? {};
    const widths = columnWidths(props);
    const gap = props.gap === "none" ? 0 : props.gap === "large" ? 24 : 12;
    const valign = props.verticalAlign === "center" ? "middle" : props.verticalAlign === "bottom" ? "bottom" : "top";
    const cells = widths
      .map((width, i) => {
        const children = Array.isArray(props[COLUMN_SLOTS[i]]) ? (props[COLUMN_SLOTS[i]] as LayoutItem[]) : [];
        return `<td style="width:${width}%;vertical-align:${valign};padding:0 ${i < widths.length - 1 ? gap / 2 : 0}px 0 ${i > 0 ? gap / 2 : 0}px">${children.map((child) => renderBlockHtml(child, ctx)).join("")}</td>`;
      })
      .join("");
    return `<table class="l-columns"><tr>${cells}</tr></table>`;
  }
  const renderer = LAYOUT_BLOCKS[item.type];
  return renderer ? `<div class="l-block">${renderer(item.props ?? {}, ctx)}</div>` : "";
}

/** Shared stylesheet of the blocks (editor canvas and PDF). */
export function layoutCss(settings: TemplateSettings) {
  const font = { Inter: "Inter", Roboto: "Roboto", "Open Sans": "'Open Sans'", Lato: "Lato" }[settings.fontName] ?? "Inter";
  const size = settings.fontSize === "small" ? 9.5 : settings.fontSize === "large" ? 11.5 : 10.5;
  return `
.l-page{font-family:${font},Arial,Helvetica,sans-serif;font-size:${size}pt;color:#111827;line-height:1.4}
.l-page *{box-sizing:border-box}
.l-block{margin:0 0 10px}
.l-columns{width:100%;border-collapse:collapse;margin:0 0 4px}
.l-columns>tbody>tr>td,.l-columns>tr>td{padding-top:0;padding-bottom:0}
.l-title{font-weight:700;letter-spacing:.02em}
.l-company{font-weight:700;font-size:1.25em;margin-bottom:2px}
.l-muted{color:#4b5563}
.l-strong{font-weight:700;margin-bottom:2px}
.l-label{color:#374151;font-weight:600;white-space:nowrap;padding-right:4px}
.l-colon{padding:0 6px 0 2px;color:#6b7280}
.l-kv{border-collapse:collapse}.l-kv td{padding:1px 0;vertical-align:top}.l-kv td.l-label{padding-right:2px}.l-kv td.l-colon{padding:1px 6px 1px 4px}
.l-stack{margin-bottom:4px}
.l-bar{color:#fff;font-weight:700;padding:4px 8px;margin-bottom:4px}
.l-heading{font-weight:700;padding:2px 0;margin-bottom:4px}
.l-box{border:1px solid #9ca3af}.l-box .l-bar{margin:0}.l-pad{padding:6px 8px}
.l-table{width:100%;border-collapse:collapse}
.l-table th{padding:5px 6px;font-weight:700;font-size:.92em}
.l-table td{padding:5px 6px;vertical-align:top}
.l-grid th,.l-grid td{border:1px solid #9ca3af}
.l-rows td{border-bottom:1px solid #d1d5db}
.l-zebra td{background:#f9fafb}
.l-table thead{display:table-header-group}.l-table tr{page-break-inside:avoid}
.l-totals{border-collapse:collapse}.l-totals td{padding:3px 6px}.l-grand td{font-weight:700;font-size:1.08em;padding-top:5px}
.l-words{margin-top:6px;padding:4px 8px;font-weight:600;text-align:center}
.l-section{margin-bottom:10px}
.l-terms-title{font-weight:700;text-align:center;text-decoration:underline;margin-bottom:6px}
.l-rich p{margin:0 0 3px}.l-list{margin:0 0 3px}.l-li{display:flex;gap:6px}.l-marker{flex:none;min-width:12px}
.l-empty{color:#9ca3af;font-style:italic;border:1px dashed #d1d5db;padding:4px 6px}
.l-print .l-empty{display:none}
`;
}

/** A complete HTML document for Chromium to print (margins come from page.pdf). */
export function renderLayoutDocument(layout: LayoutData, ctx: LayoutContext, options: { forPrint?: boolean; pagePadding?: boolean } = {}): string {
  const body = (layout.content ?? []).map((item) => renderBlockHtml(item, ctx)).join("");
  const pt = (value: number | undefined) => `${value ?? 40}pt`;
  // On screen the page margins are padding; in the PDF Chromium applies them.
  const padding = options.pagePadding ? `padding:${pt(ctx.settings.marginTop)} ${pt(ctx.settings.marginRight)} ${pt(ctx.settings.marginBottom)} ${pt(ctx.settings.marginLeft)};` : "";
  // Trial accounts: TRIAL across the page (Designer and Blocks designs alike).
  const watermark = ctx.data.trial ? watermarkOverlayHtml(documentWatermark(ctx.data.status, undefined, true)!) : "";
  return `<!doctype html><html><head><meta charset="utf-8"><style>${layoutCss(ctx.settings)}</style></head><body style="margin:0;background:#fff"><div class="l-page${options.forPrint === false ? "" : " l-print"}" style="${padding}">${body}</div>${watermark}</body></html>`;
}

/** Parses a stored layout; anything unusable becomes the starting layout. */
export function parseLayout(value: unknown): LayoutData {
  if (value && typeof value === "object" && Array.isArray((value as LayoutData).content)) return value as LayoutData;
  return STARTING_LAYOUT;
}

let idCounter = 0;
/** A block with a fresh id (Puck needs one per block). */
export const block = (type: string, props: Record<string, unknown> = {}): LayoutItem => ({ type, props: { id: `${type}-${++idCounter}`, ...props } });

/** The layout a new "Blocks (beta)" template starts from: logo | title | details, party boxes, lines, totals, terms. */
export const STARTING_LAYOUT: LayoutData = {
  root: { props: {} },
  content: [
    block("HeaderRow", {
      columns: 3,
      split: "equal",
      gap: "medium",
      verticalAlign: "top",
      column1: [block("Logo", { size: "medium", align: "left" }), block("CompanyDetails", { showName: true, showAddress: true, showContact: true, showTrn: true, align: "left" })],
      column2: [block("DocumentTitle", { align: "center", size: "medium", color: "accent" })],
      column3: [block("DocumentDetails", { align: "right", labelStyle: "table", numberLabel: "Number", dateLabel: "Date", revisedLabel: "Revised", dueLabel: "Due date" })],
    }),
    block("DetailsRow", {
      columns: 2,
      split: "equal",
      gap: "medium",
      verticalAlign: "top",
      column1: [block("Party", { headingStyle: "bar", box: "border", labelStyle: "table", showAddress: true, showEmail: true, showPhone: true, showTrn: true })],
      column2: [block("CustomFields", { labelStyle: "table" })],
    }),
    block("Subject", { style: "bar" }),
    block("Sections", { placement: "above", borders: "grid", headingStyle: "bar" }),
    block("LineItems", { borders: "grid", numbered: true, showUnit: true, zebra: false }),
    block("Totals", { width: "half", showInWords: true, wordsStyle: "bar" }),
    block("Sections", { placement: "below", borders: "grid", headingStyle: "bar" }),
    block("Terms", { title: "TERMS & CONDITIONS", headingStyle: "bar" }),
    block("FooterRow", {
      columns: 2,
      split: "equal",
      gap: "medium",
      verticalAlign: "bottom",
      column1: [block("Text", { text: "", align: "left" })],
      column2: [block("Signature", { align: "right" })],
    }),
  ],
};

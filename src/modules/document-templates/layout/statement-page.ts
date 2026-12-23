/**
 * Statements of account on the business's own page: the template's
 * letterhead, logo, your details, title, dates, party and footer, with the
 * statement's table where the line items print and the aging under it. What
 * belongs to a document (totals, subject, terms, bank details, signatures…)
 * is left out.
 */
import type { TableSection } from "@/modules/document-sections/sections";
import { applyFieldChoices } from "../print-fields";
import type { TemplateSettings } from "../template-settings";
import type { DocumentTemplateData, DocumentTemplateVariant } from "../types";
import { block, FOOTER_START, hideBlock, layoutItems, renderLayoutDocument, type LayoutItem } from "./layout-html";
import { onPage, pageLayoutOf } from "./page-layout";
import { replaceBlockAt, walkBlocks } from "./parts";

export type StatementTemplateData = Pick<DocumentTemplateData, "companyName" | "companyAddress" | "companyEmail" | "companyPhone" | "companyWebsite" | "sellerTrn" | "logoUrl" | "trial"> & {
  partyName: string;
  /** "Customer" unless set. */
  partyLabel?: string;
  partyAddress?: string;
  partyTrn?: string;
  /** "STATEMENT OF ACCOUNT" unless set. */
  title?: string;
  /** "Total due" unless set. */
  balanceLabel?: string;
  statementDate: string;
  periodLabel?: string;
  lines: { date: string; type: string; reference: string; description: string; debit: string; credit: string; balance: string }[];
  /** What is due, one entry per currency (amounts in different currencies are never added). */
  totalOutstanding: string[];
  /** Aging, one entry per currency. */
  aging?: { currencyCode: string; current: string; days30: string; days60: string; days90: string; days90Plus: string; total: string }[];
};

/** Amounts, dates and types never break across lines; the description takes the room that is left. */
const whole = (value: string) => value.replace(/ /g, "\u00a0");

function table(id: string, title: string, columns: [label: string, width: number, align: "left" | "center" | "right"][], rows: string[][]): TableSection {
  return {
    id,
    kind: "table",
    placement: "above",
    title,
    columns: columns.map(([label, width, align], index) => ({ id: `${id}-${index}`, label, width, align })),
    rows: rows.map((cells, index) => ({ id: `${id}-row-${index}`, cells })),
    numberRows: false,
    totalRow: false,
    showOnPdf: true,
  };
}

function statementTables(data: StatementTemplateData): TableSection[] {
  const lines = data.lines.length
    ? data.lines.map((line) => [whole(line.date), whole(line.type), line.reference, line.description, whole(line.debit), whole(line.credit), whole(line.balance)])
    : [["", "", "", "No posted activity", "", "", ""]];
  const agings = data.aging ?? [];
  return [
    table("statement", "", [["Date", 11, "left"], ["Type", 14, "left"], ["Reference", 13, "left"], ["Description", 23, "left"], ["Debit", 12, "right"], ["Credit", 12, "right"], ["Balance", 15, "right"]], lines),
    ...agings.map((aging) =>
      table(
        `aging-${aging.currencyCode}`,
        agings.length > 1 ? `Aging analysis (${aging.currencyCode})` : "Aging analysis",
        [["Current", 16, "right"], ["1–30 days", 16, "right"], ["31–60 days", 16, "right"], ["61–90 days", 16, "right"], ["90+ days", 16, "right"], ["Total", 20, "right"]],
        [[aging.current, aging.days30, aging.days60, aging.days90, aging.days90Plus, aging.total].map(whole)],
      ),
    ),
  ];
}

/** The template's page with the statement's tables in place of the line items, and only what a statement prints around them. */
function statementBlocks(settings: TemplateSettings): LayoutItem[] {
  let page = layoutItems(pageLayoutOf(settings)?.content);
  const printed = new Set<string>();
  for (const { item, visible, path } of walkBlocks(page)) {
    if (!visible) continue;
    let next: LayoutItem | null = null;
    switch (item.type) {
      case "LineItems":
        next = printed.has(item.type) ? hideBlock(item) : { type: "Sections", props: { ...item.props, placement: "above", headingStyle: "plain" } };
        break;
      // Typed on the template for its documents: a statement has its own.
      case "DocumentTitle":
        next = { ...item, props: { ...item.props, text: "" } };
        break;
      case "Party":
        next = { ...item, props: { ...item.props, title: "" } };
        break;
      case "Totals":
      case "Subject":
      case "Sections":
      case "BankDetails":
      case "CustomFields":
      case "Notes":
      case "Terms":
      case "Signature":
        next = hideBlock(item);
    }
    printed.add(item.type);
    if (next) page = replaceBlockAt(page, path, next);
  }
  // A page without line items still prints the statement: above its footer.
  if (!printed.has("LineItems")) {
    const footer = page.findIndex((item) => item.type === FOOTER_START);
    page.splice(footer < 0 ? page.length : footer, 0, block("Sections", { placement: "above", headingStyle: "plain", borders: "rows" }));
  }
  // And one whose title, dates or customer are hidden still says whose statement it is, and what is due.
  const missing = [["DocumentTitle", {}], ["DocumentDetails", {}], ["Party", { headingStyle: "plain" }]] as const;
  return [...missing.filter(([type]) => !printed.has(type)).map(([type, props]) => block(type, props)), ...page];
}

/** A statement as the HTML page Chromium prints, on a template's look. */
export function renderStatementHtml(statement: StatementTemplateData, template: TemplateSettings): string {
  const page = applyFieldChoices(onPage(template), { "details.date": true, "details.references": true });
  // Seven columns: one size down. A template's own watermark text is for its documents.
  const settings: TemplateSettings = { ...page, fontSize: "small", watermarkText: "" };
  const variant: DocumentTemplateVariant = {
    title: statement.title || "STATEMENT OF ACCOUNT",
    partyLabel: statement.partyLabel || "Customer",
    totalLabel: "",
    showDueDate: false,
    showBuyerTrn: true,
    showTax: false,
    showBank: false,
    showLineDetails: false,
  };
  const data: DocumentTemplateData = {
    companyName: statement.companyName,
    companyAddress: statement.companyAddress,
    companyEmail: statement.companyEmail,
    companyPhone: statement.companyPhone,
    companyWebsite: statement.companyWebsite,
    sellerTrn: statement.sellerTrn,
    logoUrl: statement.logoUrl,
    trial: statement.trial,
    invoiceTitle: variant.title,
    invoiceNumber: "",
    invoiceDate: statement.statementDate,
    references: [
      { label: "Period", value: statement.periodLabel ?? "" },
      { label: statement.balanceLabel || "Total due", value: statement.totalOutstanding.map(whole).join("\n") },
    ],
    customerName: statement.partyName,
    customerAddress: statement.partyAddress,
    customerTrn: statement.partyTrn,
    lines: [],
    subtotal: "",
    tax: "",
    total: "",
    contentSections: statementTables(statement),
  };
  return renderLayoutDocument({ content: statementBlocks(settings) }, { data, variant, settings });
}

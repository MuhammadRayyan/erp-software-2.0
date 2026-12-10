/**
 * Designer (beta): a page made of fixed parts (header, parties, subject,
 * sections, line items, totals, terms, footer) in an order the user picks,
 * each with a few options and arrangements chosen from pictures. No dragging,
 * no blank page: a design starts from a preset and is changed by clicking a
 * part of the preview. It is turned into the same blocks as Blocks (beta)
 * (designToLayout), so it prints through the same HTML renderer.
 */
import { block, type LayoutData, type LayoutItem } from "./layout-html";

const PART_KEYS = ["header", "parties", "subject", "sectionsAbove", "lines", "totals", "sectionsBelow", "bank", "terms", "note", "footer"] as const;
export type PartKey = (typeof PART_KEYS)[number];

export const PART_LABELS: Record<PartKey, string> = {
  header: "Header",
  parties: "Customer and details",
  subject: "Subject",
  sectionsAbove: "Sections above the lines",
  lines: "Line items",
  totals: "Totals",
  sectionsBelow: "Sections below the lines",
  bank: "Bank details",
  terms: "Terms and conditions",
  note: "Note",
  footer: "Signature and footer",
};

export type HeaderArrangement = "logo-left" | "logo-center" | "logo-right" | "letterhead";
export type PartiesArrangement = "customer" | "two-boxes" | "customer-details";
export type FooterArrangement = "signature-right" | "two-signatures" | "text-only";

type TableLook = { headerColor: string; headerTextColor: string; borders: "grid" | "rows" | "none"; zebra: boolean };

export type Design = {
  preset: string;
  /** The parts in print order; hidden ones are left out of the page. */
  order: PartKey[];
  hidden: PartKey[];
  header: { arrangement: HeaderArrangement; logoSize: "small" | "medium" | "large"; titleText: string; titleSize: "small" | "medium" | "large"; showCompanyDetails: boolean };
  parties: {
    arrangement: PartiesArrangement;
    headingStyle: "bar" | "underline" | "plain";
    headingColor: string;
    box: "border" | "none";
    labelStyle: "table" | "stacked";
    showEmail: boolean;
    showPhone: boolean;
  };
  subject: { style: "bar" | "plain" };
  sections: TableLook & { headingStyle: "bar" | "underline" | "plain" };
  lines: TableLook & { numbered: boolean; showUnit: boolean };
  totals: { placement: "box" | "in-table"; width: "half" | "full"; title: string; subtotalLabel: string; taxLabel: string; totalLabel: string; showInWords: boolean; wordsStyle: "bar" | "light" };
  terms: { title: string; headingStyle: "bar" | "plain"; headingColor: string };
  /** Free text the user places anywhere (hidden until they show it). */
  note: { text: string; align: "left" | "center" | "right"; boxed: boolean; bold: boolean };
  /** Bank details from Banking → Accounts; only the look is set here. */
  bank: { title: string; headingStyle: "bar" | "underline" | "plain"; box: "border" | "none" };
  footer: { arrangement: FooterArrangement; text: string; signatureLabel: string; customerLabel: string };
};

const BASE: Design = {
  preset: "modern",
  order: [...PART_KEYS],
  hidden: ["bank", "note"],
  header: { arrangement: "logo-left", logoSize: "medium", titleText: "", titleSize: "medium", showCompanyDetails: true },
  parties: { arrangement: "customer", headingStyle: "underline", headingColor: "", box: "none", labelStyle: "table", showEmail: true, showPhone: true },
  subject: { style: "plain" },
  sections: { headerColor: "", headerTextColor: "#ffffff", borders: "grid", zebra: false, headingStyle: "plain" },
  lines: { headerColor: "", headerTextColor: "#ffffff", borders: "rows", zebra: false, numbered: true, showUnit: true },
  totals: { placement: "box", width: "half", title: "", subtotalLabel: "", taxLabel: "", totalLabel: "", showInWords: true, wordsStyle: "light" },
  terms: { title: "", headingStyle: "plain", headingColor: "#e5e7eb" },
  note: { text: "", align: "left", boxed: false, bold: false },
  bank: { title: "", headingStyle: "underline", box: "none" },
  footer: { arrangement: "signature-right", text: "", signatureLabel: "", customerLabel: "For customer (name and mobile)" },
};

export type DesignPreset = { key: string; label: string; description: string; primaryColor: string; design: Design };

/** Ready-made designs; three follow the sample quotes and invoice the owner shared. */
export const DESIGN_PRESETS: DesignPreset[] = [
  { key: "modern", label: "Modern", description: "Clean, light lines", primaryColor: "#356fd0", design: BASE },
  {
    key: "two-boxes",
    label: "Two boxes",
    description: "Customer and your details side by side, coloured bars",
    primaryColor: "#1f5f6b",
    design: {
      ...BASE,
      preset: "two-boxes",
      header: { ...BASE.header, arrangement: "logo-left", showCompanyDetails: false },
      parties: { ...BASE.parties, arrangement: "two-boxes", headingStyle: "bar", box: "border" },
      subject: { style: "bar" },
      sections: { ...BASE.sections, headingStyle: "bar" },
      lines: { ...BASE.lines, borders: "grid" },
      totals: { ...BASE.totals, title: "", wordsStyle: "bar" },
      terms: { title: "TERMS & CONDITIONS", headingStyle: "bar", headingColor: "#e5e7eb" },
      footer: { ...BASE.footer, arrangement: "text-only", text: "Thank you for your patronage." },
    },
  },
  {
    key: "bordered",
    label: "Bordered",
    description: "Letterhead, title centred, boxed table",
    primaryColor: "#111827",
    design: {
      ...BASE,
      preset: "bordered",
      header: { ...BASE.header, arrangement: "letterhead", titleSize: "large" },
      parties: { ...BASE.parties, arrangement: "customer-details", headingStyle: "plain", box: "border" },
      subject: { style: "bar" },
      sections: { ...BASE.sections, headerColor: "#ffffff", headerTextColor: "#111827" },
      lines: { ...BASE.lines, headerColor: "#ffffff", headerTextColor: "#111827", borders: "grid" },
      totals: { ...BASE.totals, subtotalLabel: "Total excluding VAT", totalLabel: "Total including VAT", wordsStyle: "light" },
      terms: { title: "TERMS & CONDITIONS", headingStyle: "plain", headingColor: "#e5e7eb" },
    },
  },
  {
    key: "totals-in-table",
    label: "Totals in table",
    description: "Tax invoice style, totals under the amounts",
    primaryColor: "#b91c1c",
    design: {
      ...BASE,
      preset: "totals-in-table",
      header: { ...BASE.header, arrangement: "letterhead" },
      parties: { ...BASE.parties, arrangement: "customer-details", headingStyle: "plain", box: "none" },
      lines: { ...BASE.lines, headerColor: "#f3f4f6", headerTextColor: "#111827", borders: "grid" },
      totals: { ...BASE.totals, placement: "in-table", wordsStyle: "light" },
      footer: { ...BASE.footer, arrangement: "two-signatures" },
    },
  },
  {
    key: "compact",
    label: "Compact",
    description: "Small header, more room for lines",
    primaryColor: "#334155",
    design: {
      ...BASE,
      preset: "compact",
      header: { ...BASE.header, logoSize: "small", titleSize: "small" },
      parties: { ...BASE.parties, headingStyle: "plain", labelStyle: "stacked", showPhone: false },
      lines: { ...BASE.lines, borders: "none", zebra: true },
      totals: { ...BASE.totals, showInWords: false },
    },
  },
];

/** A stored design with anything missing filled from the base design. */
export function parseDesign(value: unknown): Design {
  if (!value || typeof value !== "object") return DESIGN_PRESETS[1].design;
  const v = value as Partial<Design>;
  const order = Array.isArray(v.order) ? v.order.filter((k): k is PartKey => (PART_KEYS as readonly string[]).includes(k)) : [];
  return {
    ...BASE,
    ...v,
    order: [...order, ...PART_KEYS.filter((k) => !order.includes(k))],
    // A part added after the design was saved (the note) starts hidden.
    hidden: [...new Set([
      ...(Array.isArray(v.hidden) ? v.hidden.filter((k): k is PartKey => (PART_KEYS as readonly string[]).includes(k)) : []),
      ...(order.length ? BASE.hidden.filter((k) => !order.includes(k)) : Array.isArray(v.hidden) ? [] : BASE.hidden),
    ])],
    header: { ...BASE.header, ...v.header },
    parties: { ...BASE.parties, ...v.parties },
    subject: { ...BASE.subject, ...v.subject },
    sections: { ...BASE.sections, ...v.sections },
    lines: { ...BASE.lines, ...v.lines },
    totals: { ...BASE.totals, ...v.totals },
    terms: { ...BASE.terms, ...v.terms },
    note: { ...BASE.note, ...v.note },
    bank: { ...BASE.bank, ...v.bank },
    footer: { ...BASE.footer, ...v.footer },
  };
}

const row = (type: string, columns: number, cells: LayoutItem[][], extra: Record<string, unknown> = {}) =>
  block(type, { columns, split: "equal", gap: "medium", verticalAlign: "top", column1: cells[0] ?? [], column2: cells[1] ?? [], column3: cells[2] ?? [], ...extra });

/** The blocks one part prints as. */
export function partBlocks(design: Design, key: PartKey): LayoutItem[] {
  const h = design.header;
  const title = (align: string) => block("DocumentTitle", { text: h.titleText, size: h.titleSize, align, color: "accent" });
  const logo = (align: string) => block("Logo", { size: h.logoSize, align });
  const company = (align: string) =>
    h.showCompanyDetails ? [block("CompanyDetails", { showName: true, showAddress: true, showContact: true, showTrn: true, align })] : [];
  const details = (align: string) => block("DocumentDetails", { align, labelStyle: "table", numberLabel: "Number", dateLabel: "Date", revisedLabel: "Revised", dueLabel: "Due date" });
  const p = design.parties;
  const party = block("Party", {
    headingStyle: p.headingStyle,
    color: p.headingColor,
    box: p.box,
    labelStyle: p.labelStyle,
    showAddress: true,
    showEmail: p.showEmail,
    showPhone: p.showPhone,
    showTrn: true,
  });
  const tableLook = (look: TableLook) => ({ headerColor: look.headerColor, headerTextColor: look.headerTextColor, borders: look.borders, zebra: look.zebra });

  switch (key) {
    case "header":
      if (h.arrangement === "logo-center") return [row("HeaderRow", 3, [company("left"), [logo("center"), title("center")], [details("right")]], { split: "wide-middle" })];
      if (h.arrangement === "logo-right") return [row("HeaderRow", 3, [[title("left"), details("left")], [], [logo("right"), ...company("right")]])];
      if (h.arrangement === "letterhead") return [row("HeaderRow", 2, [[logo("left")], company("right")], { verticalAlign: "center" }), title("center")];
      return [row("HeaderRow", 3, [[logo("left"), ...company("left")], [title("center")], [details("right")]])];
    case "parties":
      if (p.arrangement === "two-boxes") {
        return [row("DetailsRow", 2, [[party], [block("CompanyBox", { headingStyle: p.headingStyle, color: p.headingColor, box: p.box, labelStyle: p.labelStyle })]]), block("CustomFields", { labelStyle: "table" })];
      }
      // Number and dates beside the customer, unless the header already prints them.
      if (p.arrangement === "customer-details" && h.arrangement === "letterhead") {
        return [row("DetailsRow", 2, [[party], [details("right"), block("CustomFields", { labelStyle: "table" })]])];
      }
      return [row("DetailsRow", 2, [[party], [block("CustomFields", { labelStyle: "table" })]])];
    case "subject":
      return [block("Subject", { style: design.subject.style })];
    case "sectionsAbove":
    case "sectionsBelow":
      return [block("Sections", { placement: key === "sectionsAbove" ? "above" : "below", headingStyle: design.sections.headingStyle, ...tableLook(design.sections) })];
    case "lines": {
      const t = design.totals;
      return [
        block("LineItems", {
          ...tableLook(design.lines),
          numbered: design.lines.numbered,
          showUnit: design.lines.showUnit,
          totalsInTable: t.placement === "in-table",
          subtotalLabel: t.subtotalLabel,
          taxLabel: t.taxLabel,
          totalLabel: t.totalLabel,
        }),
      ];
    }
    case "totals": {
      const t = design.totals;
      return [block("Totals", { inTable: t.placement === "in-table", width: t.width, title: t.title, subtotalLabel: t.subtotalLabel, taxLabel: t.taxLabel, totalLabel: t.totalLabel, showInWords: t.showInWords, wordsStyle: t.wordsStyle })];
    }
    case "terms":
      return [block("Terms", { title: design.terms.title, headingStyle: design.terms.headingStyle, headingColor: design.terms.headingColor })];
    case "bank":
      return [block("BankDetails", { title: design.bank.title, headingStyle: design.bank.headingStyle, box: design.bank.box, color: p.headingColor, labelStyle: "table" })];
    case "note": {
      const n = design.note;
      return [block("Text", { text: n.text, align: n.align, boxed: n.boxed, bold: n.bold })];
    }
    case "footer": {
      const f = design.footer;
      const text = f.text ? [block("Text", { text: f.text, align: "left" })] : [];
      if (f.arrangement === "text-only") return text.length ? text : [block("Spacer", { size: "small" })];
      if (f.arrangement === "two-signatures") {
        return [row("FooterRow", 2, [[block("Signature", { label: f.customerLabel, align: "left" })], [block("Signature", { label: f.signatureLabel, align: "right" })]], { verticalAlign: "bottom" })];
      }
      return [row("FooterRow", 2, [text, [block("Signature", { label: f.signatureLabel, align: "right" })]], { verticalAlign: "bottom" })];
    }
  }
}

/** The whole page as blocks, parts in the design's order, hidden ones left out. */
export function designToLayout(value: unknown): LayoutData {
  const design = parseDesign(value);
  return { root: { props: {} }, content: design.order.filter((key) => !design.hidden.includes(key)).flatMap((key) => partBlocks(design, key)) };
}

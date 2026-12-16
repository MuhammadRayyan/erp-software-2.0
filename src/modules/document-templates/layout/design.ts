/**
 * Designer (beta) designs as they were stored: kept only so older templates
 * can be read and converted to the one page model (parts.ts,
 * normalizeTemplateSettings). The Designer itself is gone.
 */
const PART_KEYS = ["header", "parties", "subject", "sectionsAbove", "lines", "totals", "sectionsBelow", "bank", "terms", "note", "footer"] as const;
export type PartKey = (typeof PART_KEYS)[number];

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

/** A stored design with anything missing filled from the base design. */
export function parseDesign(value: unknown): Design {
  if (!value || typeof value !== "object") return BASE;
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

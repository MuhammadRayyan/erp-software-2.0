/**
 * Every option of the page's blocks and parts, described once. The Advanced
 * editor (Puck, layout-editor.tsx) builds each block's fields from
 * BLOCK_SPECS, and the Simple editor's side panels (part-panels.tsx) are
 * made of the very same specs: an option part's panel lists its block's
 * specs (its props are that block's props), and a zone part's panel (header,
 * customer, footer) points each spec at the block inside the part that holds
 * it (`block`). One list, so the two editors cannot drift apart.
 */
import type { TemplateSettings } from "../template-settings";
import type { PrintGroup } from "../print-fields";
import type { PartType } from "./parts";
import type { ElementKey } from "./parts-view";

type Props = Record<string, unknown>;
export type Option = { value: string; label: string };

/** Keys of template settings a panel edits directly (wording per document type, the payment note). */
export type SettingKey = "customDocumentTitle" | "customPartyLabel" | "customDescriptionLabel" | "customQuantityLabel" | "customUnitPriceLabel" | "customDiscountLabel" | "customTaxLabel" | "customAmountLabel" | "customTotalLabel" | "paymentInstructions";

/**
 * In a zone part's panel, the block a spec edits: its type, or "Signature:customer"
 * for the customer's signature line. Several: written to each of them, read from the first.
 */
export type BlockTarget = string | string[];

type Target = { when?: (p: Props) => boolean; block?: BlockTarget };

export type FieldSpec =
  /** A heading over the fields that follow (Simple only). */
  | { kind: "group"; label: string; when?: (p: Props) => boolean }
  | ({ kind: "choice"; key: string; label: string; options: Option[] } & Target)
  /** On/off; `on`/`off` are the stored values (true/false unless given). */
  | ({ kind: "switch"; key: string; label: string; on?: string | boolean; off?: string | boolean; yes?: string; no?: string } & Target)
  /** `create`: shown even when the block is missing, which typing then adds (footer text). */
  | ({ kind: "text"; key: string; label: string; max: number; multiline?: boolean; create?: boolean } & Target)
  /** A colour; `reset` is the stored value meaning "the default" (shown as `defaultLabel`). */
  | ({ kind: "color"; key: string; label: string; reset: string; defaultLabel: string } & Target)
  /** A template setting rather than a block option (Simple only). `perType`: wording saved per document type. */
  | { kind: "setting"; key: SettingKey; label: string; max: number; multiline?: boolean; perType?: boolean; when?: (p: Props) => boolean }
  /** Where an element of the header sits (Simple only): its block moves between zones (parts-view.ts). */
  | { kind: "position"; element: ElementKey; label: string; options: Option[]; when?: (p: Props) => boolean }
  /**
   * The part's "show" ticks: the print fields (print-fields.ts) of this
   * panel and group, one tick per field, written through the registry. In
   * Advanced, an option part shows them as switches on its own props.
   */
  | { kind: "print"; group: PrintGroup; when?: (p: Props) => boolean };

/** The specs a block option can be drawn from in Puck (no headings, settings or Simple-only kinds). */
export type BlockFieldSpec = Extract<FieldSpec, { kind: "choice" | "switch" | "text" | "color" }>;

const LCR: Option[] = [
  { value: "left", label: "Left" },
  { value: "center", label: "Centre" },
  { value: "right", label: "Right" },
];
/** "Auto": follows the zone the block sits in (parts.ts ZONE_ALIGN; left anywhere else). */
const ALIGN: Option[] = [...LCR, { value: "auto", label: "Auto" }];
const SML: Option[] = [
  { value: "small", label: "Small" },
  { value: "medium", label: "Medium" },
  { value: "large", label: "Large" },
];
const HEADING: Option[] = [
  { value: "bar", label: "Bar" },
  { value: "underline", label: "Underline" },
  { value: "plain", label: "Plain" },
];
const HEADING_OR_NONE: Option[] = [...HEADING, { value: "none", label: "None" }];
const LABELS: Option[] = [
  { value: "table", label: "Label : value" },
  { value: "stacked", label: "Label above" },
];
const BORDERS: Option[] = [
  { value: "grid", label: "Grid" },
  { value: "rows", label: "Rows" },
  { value: "none", label: "None" },
];
const show = (key: string, label: string): FieldSpec => ({ kind: "switch", key, label });
const yesNo = (key: string, label: string): FieldSpec => ({ kind: "switch", key, label, yes: "Yes", no: "No" });
const align: FieldSpec = { kind: "choice", key: "align", label: "Align", options: ALIGN };
const labelStyle: FieldSpec = { kind: "choice", key: "labelStyle", label: "Labels", options: LABELS };
const boxSwitch: FieldSpec = { kind: "switch", key: "box", label: "Border around the box", on: "border", off: "none", yes: "Border", no: "None" };
const headingColor = (key = "color"): FieldSpec => ({ kind: "color", key, label: "Heading colour", reset: "", defaultLabel: "Main colour", when: (p) => p.headingStyle !== "plain" && p.headingStyle !== "none" });
const tableLook: FieldSpec[] = [
  { kind: "color", key: "headerColor", label: "Header colour", reset: "", defaultLabel: "Main colour" },
  { kind: "color", key: "headerTextColor", label: "Header text", reset: "#ffffff", defaultLabel: "White" },
  { kind: "choice", key: "borders", label: "Borders", options: BORDERS },
  yesNo("zebra", "Shade alternate rows"),
];

export type BlockSpec = { label: string; fields: FieldSpec[]; defaults: Props };

/** Each plain block: its name, its options and what a new one starts with (drawing is shared with the PDF, layout-html.ts). */
export const BLOCK_SPECS: Record<string, BlockSpec> = {
  Logo: {
    label: "Logo",
    fields: [{ kind: "choice", key: "size", label: "Size", options: [...SML, { value: "xlarge", label: "Extra large" }] }, align],
    defaults: { size: "medium", align: "auto" },
  },
  CompanyDetails: {
    label: "Your details",
    fields: [show("showName", "Name"), show("showAddress", "Address"), show("showPhone", "Phone"), show("showEmail", "Email"), show("showWebsite", "Website"), show("showTrn", "TRN"), { kind: "text", key: "tagline", label: "Tagline", max: 120 }, align],
    defaults: { showName: true, showAddress: true, showPhone: true, showEmail: true, showWebsite: false, showTrn: true, tagline: "", align: "auto" },
  },
  CompanyBox: {
    label: "Your details box",
    fields: [
      { kind: "choice", key: "headingStyle", label: "Heading style", options: HEADING_OR_NONE },
      headingColor(),
      boxSwitch,
      labelStyle,
      show("showAddress", "Address"),
      show("showPhone", "Phone"),
      show("showEmail", "Email"),
      show("showTrn", "TRN"),
    ],
    defaults: { headingStyle: "bar", color: "", box: "border", labelStyle: "table", showAddress: true, showPhone: true, showEmail: true, showTrn: true },
  },
  DocumentTitle: {
    label: "Title",
    fields: [
      { kind: "text", key: "text", label: "Title on every document type (empty: each its own)", max: 80 },
      { kind: "choice", key: "size", label: "Size", options: SML },
      align,
      { kind: "choice", key: "color", label: "Colour", options: [{ value: "accent", label: "Main colour" }, { value: "text", label: "Black" }] },
    ],
    defaults: { text: "", size: "medium", align: "auto", color: "accent" },
  },
  DocumentDetails: {
    label: "Number and dates",
    fields: [
      { kind: "text", key: "numberLabel", label: "Number label", max: 40 },
      { kind: "text", key: "dateLabel", label: "Date label", max: 40 },
      { kind: "text", key: "revisedLabel", label: "Revised label", max: 40 },
      { kind: "text", key: "dueLabel", label: "Due / valid until label", max: 40 },
      show("showNumber", "Number"),
      show("showDate", "Date"),
      show("showSupplyDate", "Date of supply"),
      show("showSupplyEmirate", "Place of supply"),
      show("showDue", "Due or valid until"),
      show("showRevised", "Revised date"),
      show("showReferences", "References"),
      show("showOwnNumbers", "Our quote and order numbers"),
      show("showDeliveryNotes", "Delivery notes"),
      yesNo("showSellerTrn", "Your TRN with the number"),
      labelStyle,
      align,
    ],
    defaults: {
      numberLabel: "Number",
      dateLabel: "Date",
      revisedLabel: "Revised",
      dueLabel: "",
      showNumber: true,
      showDate: true,
      showSupplyDate: true,
      showSupplyEmirate: true,
      showDue: true,
      showRevised: true,
      showReferences: true,
      showOwnNumbers: false,
      showDeliveryNotes: false,
      showSellerTrn: false,
      labelStyle: "table",
      align: "auto",
    },
  },
  Party: {
    label: "Customer / supplier",
    fields: [
      { kind: "text", key: "title", label: "Heading (empty: Bill to, Supplier…)", max: 60 },
      { kind: "choice", key: "headingStyle", label: "Heading style", options: HEADING_OR_NONE },
      headingColor(),
      boxSwitch,
      labelStyle,
      show("showAddress", "Address"),
      show("showEmail", "Email"),
      show("showPhone", "Phone"),
      show("showTrn", "TRN"),
    ],
    defaults: { title: "", headingStyle: "bar", color: "", box: "border", labelStyle: "table", showAddress: true, showEmail: true, showPhone: true, showTrn: true },
  },
  Subject: {
    label: "Subject",
    fields: [{ kind: "choice", key: "style", label: "Style", options: [{ value: "bar", label: "Grey bar" }, { value: "plain", label: "Plain" }] }],
    defaults: { style: "bar" },
  },
  CustomFields: { label: "Custom fields", fields: [labelStyle], defaults: { labelStyle: "table" } },
  LineItems: {
    label: "Line items",
    fields: [
      ...tableLook,
      yesNo("numbered", "Number the rows"),
      show("showQuantity", "Quantity"),
      show("showUnit", "Unit"),
      show("showUnitPrice", "Unit price"),
      show("showTax", "VAT"),
      show("showDiscount", "Discount"),
      show("showProject", "Project"),
      show("showAmount", "Amount"),
      show("showLineNotes", "Line notes"),
      show("showLineCustomFields", "Line custom fields"),
      show("showBaseAmount", "Amounts in AED"),
      show("showReference", "Reference (statements)"),
      show("showAging", "Aging (statements)"),
    ],
    defaults: {
      headerColor: "",
      headerTextColor: "#ffffff",
      borders: "grid",
      zebra: false,
      numbered: true,
      showQuantity: true,
      showUnit: true,
      showUnitPrice: true,
      showTax: true,
      showDiscount: true,
      showProject: false,
      showAmount: true,
      showLineNotes: true,
      showLineCustomFields: true,
      showBaseAmount: true,
      showReference: true,
      showAging: true,
    },
  },
  Totals: {
    label: "Totals",
    fields: [
      { kind: "choice", key: "width", label: "Width", options: [{ value: "half", label: "Half" }, { value: "full", label: "Full" }] },
      { kind: "text", key: "title", label: "Heading", max: 60 },
      { kind: "text", key: "subtotalLabel", label: "Total before VAT label", max: 60 },
      { kind: "text", key: "taxLabel", label: "VAT label", max: 60 },
      { kind: "text", key: "totalLabel", label: "Total label", max: 60 },
      yesNo("showInWords", "Amount in words"),
      { kind: "choice", key: "wordsStyle", label: "Words band", options: [{ value: "bar", label: "Coloured" }, { value: "light", label: "Light" }], when: (p) => p.showInWords !== false },
      show("showPaid", "Received and balance due"),
      show("showForeign", "Exchange rate and AED amounts"),
      show("showReverseCharge", "Reverse charge statement"),
      show("showAdvances", "Advances (payslips)"),
      show("showPayments", "Payments (payslips)"),
      show("showYearToDate", "Year to date (payslips)"),
    ],
    defaults: { title: "", subtotalLabel: "", taxLabel: "", totalLabel: "", width: "half", showInWords: true, wordsStyle: "bar", showPaid: true, showForeign: true, showReverseCharge: true, showAdvances: true, showPayments: true, showYearToDate: true },
  },
  Sections: {
    label: "Document sections",
    fields: [
      { kind: "choice", key: "placement", label: "Sections", options: [{ value: "above", label: "Above the lines" }, { value: "below", label: "Below the lines" }] },
      { kind: "choice", key: "headingStyle", label: "Section titles", options: HEADING_OR_NONE },
      ...tableLook,
    ],
    defaults: { placement: "above", headingStyle: "bar", headerColor: "", headerTextColor: "#ffffff", borders: "grid", zebra: false },
  },
  BankDetails: {
    label: "Bank details",
    fields: [{ kind: "text", key: "title", label: "Heading", max: 60 }, { kind: "choice", key: "headingStyle", label: "Heading style", options: HEADING }, headingColor(), boxSwitch, labelStyle],
    defaults: { title: "", headingStyle: "underline", color: "", box: "none", labelStyle: "table" },
  },
  Terms: {
    label: "Terms and conditions",
    fields: [
      { kind: "text", key: "title", label: "Title above the terms", max: 60 },
      { kind: "choice", key: "headingStyle", label: "Section headings", options: [{ value: "bar", label: "Bar" }, { value: "plain", label: "Plain" }] },
      { kind: "color", key: "headingColor", label: "Bar colour", reset: "#e5e7eb", defaultLabel: "Light grey", when: (p) => p.headingStyle !== "plain" },
    ],
    defaults: { title: "TERMS & CONDITIONS", headingStyle: "bar", headingColor: "#e5e7eb" },
  },
  Notes: {
    label: "Notes",
    fields: [{ kind: "text", key: "title", label: "Heading", max: 60 }, { kind: "choice", key: "headingStyle", label: "Heading style", options: [{ value: "plain", label: "Plain" }, { value: "underline", label: "Underline" }, { value: "bar", label: "Bar" }] }, headingColor()],
    defaults: { title: "Notes", headingStyle: "plain", color: "" },
  },
  Text: {
    label: "Text",
    fields: [{ kind: "text", key: "text", label: "Text", max: 1000, multiline: true }, align, yesNo("bold", "Bold"), yesNo("boxed", "Box around it")],
    defaults: { text: "Thank you for your business.", align: "auto", bold: false, boxed: false },
  },
  Signature: {
    label: "Signature",
    fields: [{ kind: "text", key: "label", label: "Label", max: 60 }, show("showImage", "Signature image"), align],
    defaults: { label: "", showImage: true, align: "auto" },
  },
  Spacer: { label: "Space or line", fields: [{ kind: "choice", key: "size", label: "Space", options: SML }, yesNo("line", "Line")], defaults: { size: "medium", line: false } },
};

/** One block's specs by key, the same objects (so a panel shows exactly what Advanced shows). */
function pick(type: string, keys: string[], extra: Partial<Target> = {}): FieldSpec[] {
  const fields = BLOCK_SPECS[type].fields;
  return keys.map((key) => {
    const spec = fields.find((field) => "key" in field && field.key === key);
    if (!spec) throw new Error(`No ${key} option on ${type}`);
    return { ...spec, ...extra } as FieldSpec;
  });
}

/** With a condition on the part's own props (an option part's placement), keeping the block spec's own condition too. */
const when = (spec: FieldSpec, condition: (p: Props) => boolean): FieldSpec => {
  const own = spec.when;
  return { ...spec, when: (p: Props) => condition(p) && (!own || own(p)) } as FieldSpec;
};

/** Positions an element of the header can take (parts-view.ts moves its block). */
export const POSITIONS: Option[] = [...LCR, { value: "below", label: "Below" }, { value: "none", label: "None" }];

export const PART_FIELDS: Record<PartType, FieldSpec[]> = {
  HeaderPart: [
    { kind: "group", label: "Logo" },
    { kind: "position", element: "logo", label: "Logo", options: POSITIONS },
    ...pick("Logo", ["size"], { block: "Logo" }),
    { kind: "group", label: "Your details" },
    { kind: "position", element: "company", label: "Your details", options: POSITIONS },
    { kind: "print", group: "header" },
    ...pick("CompanyDetails", ["tagline"], { block: "CompanyDetails" }),
    { kind: "group", label: "Title" },
    { kind: "setting", key: "customDocumentTitle", label: "Title", max: 80, perType: true },
    { kind: "position", element: "title", label: "Position", options: POSITIONS },
    ...pick("DocumentTitle", ["size", "color"], { block: "DocumentTitle" }),
    { kind: "group", label: "Number and dates" },
    { kind: "position", element: "details", label: "Position", options: [...POSITIONS.slice(0, 4), { value: "parties", label: "With the customer" }, POSITIONS[4]] },
    { kind: "print", group: "details" },
    { kind: "group", label: "Layout" },
    {
      kind: "choice",
      key: "divider",
      label: "Line under the header",
      options: [
        { value: "none", label: "None" },
        { value: "line", label: "Line" },
        { value: "band", label: "Colour band" },
      ],
    },
    {
      kind: "choice",
      key: "verticalAlign",
      label: "Line up",
      options: [
        { value: "top", label: "Top" },
        { value: "center", label: "Middle" },
      ],
    },
  ],
  PartiesPart: [
    { kind: "setting", key: "customPartyLabel", label: "Heading", max: 60, perType: true },
    // Heading style, colour, box and labels: the customer box and your details box beside it alike.
    ...pick("Party", ["headingStyle", "color", "box", "labelStyle"], { block: ["Party", "CompanyBox"] }),
    { kind: "group", label: "Show" },
    { kind: "print", group: "customer" },
  ],
  SubjectPart: pick("Subject", ["style"]),
  SectionsPart: pick("Sections", ["placement", "headingStyle", "headerColor", "headerTextColor", "borders", "zebra"]),
  LinesPart: [
    { kind: "group", label: "Table" },
    ...pick("LineItems", ["headerColor", "headerTextColor", "borders", "zebra"]),
    { kind: "group", label: "Show" },
    { kind: "print", group: "lines" },
    { kind: "group", label: "Column names" },
    { kind: "setting", key: "customDescriptionLabel", label: "Description", max: 60, perType: true },
    { kind: "setting", key: "customQuantityLabel", label: "Quantity", max: 40, perType: true },
    { kind: "setting", key: "customUnitPriceLabel", label: "Unit price", max: 40, perType: true },
    { kind: "setting", key: "customDiscountLabel", label: "Discount", max: 40, perType: true },
    { kind: "setting", key: "customTaxLabel", label: "VAT", max: 40, perType: true },
    { kind: "setting", key: "customAmountLabel", label: "Amount", max: 40, perType: true },
  ],
  TotalsPart: [
    {
      kind: "choice",
      key: "placement",
      label: "Totals",
      options: [
        { value: "box", label: "Box" },
        { value: "in-table", label: "In the line table" },
      ],
    },
    ...pick("Totals", ["width", "title"]).map((spec) => when(spec, (p) => p.placement !== "in-table")),
    ...pick("Totals", ["subtotalLabel", "taxLabel"]),
    { kind: "setting", key: "customTotalLabel", label: "Total label", max: 60, perType: true },
    { kind: "print", group: "totals" },
    ...pick("Totals", ["wordsStyle"]),
  ],
  BankPart: [...pick("BankDetails", ["title", "headingStyle", "color", "box", "labelStyle"]), { kind: "setting", key: "paymentInstructions", label: "Payment note", max: 1000, multiline: true }],
  NotesPart: pick("Notes", ["title", "headingStyle"]),
  TermsPart: pick("Terms", ["title", "headingStyle", "headingColor"]),
  FooterPart: [
    { ...pick("Text", ["text"])[0], block: "Text", create: true, max: 250 } as FieldSpec,
    ...pick("Text", ["align"], { block: "Text" }).map((spec) => when(spec, (p) => typeof p.text === "string" && p.text.trim() !== "")),
    { ...pick("Signature", ["label"])[0], label: "Your signature label", block: "Signature" } as FieldSpec,
    { ...pick("Signature", ["label"])[0], label: "Customer signature label", block: "Signature:customer" } as FieldSpec,
    { kind: "print", group: "footer" },
  ],
};

/** Plain blocks with a Simple panel. */
export const PLAIN_FIELDS: Record<string, FieldSpec[]> = {
  Text: BLOCK_SPECS.Text.fields,
  Spacer: BLOCK_SPECS.Spacer.fields,
};

/** Whether a field shows for these props. */
export const fieldVisible = (field: FieldSpec, props: Props) => !field.when || field.when(props);

/** The value a switch field reads as "on". */
export const switchOn = (field: Extract<FieldSpec, { kind: "switch" }>, props: Props) => props[field.key] === (field.on ?? true);

/** The settings a field edits, typed for the panel. */
export const settingValue = (settings: TemplateSettings, key: SettingKey) => (settings[key] as string | undefined) ?? "";

/** The block types a spec's target names (the first is read). */
export const targetTypes = (target: BlockTarget) => (Array.isArray(target) ? target : [target]);

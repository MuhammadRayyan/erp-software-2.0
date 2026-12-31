/**
 * The printable fields of a PDF template: one list behind the template's
 * Fields list, the "show" ticks of the part panels, each document's Fields
 * popover, the activity log wording and new-field versioning.
 *
 * The registry is a view over the page, not a second store: a field's value
 * lives in the page, on block and part props (layout/parts.ts,
 * layout/layout-html.ts). `fieldStates` reads it, `applyFieldChoices` writes
 * it. A field can have several targets (your TRN is in your details, your
 * details box and next to the number): it is shown when any target is on in
 * a block that prints; turning it off sets every target; turning it on
 * (when it does not print yet) sets one place: the first block that prints,
 * by the target's order of block types, or shows the block, or adds it to its
 * home zone. Blocks inside hidden parts have nowhere to print. Which document
 * types can print a field comes from document-capabilities.ts.
 *
 * Keys are stable and never reused (RETIRED_PRINT_FIELD_KEYS). A field added
 * in a later registry version says `since`, and `existing` is its value on
 * templates saved before that version (the owner's rule: new fields are off
 * on existing templates, on for new ones). Browser-safe.
 */
import { MAX_NESTING, hideBlock, isHidden, layoutItems, parseLayout, showBlock, shownFlag, type LayoutItem } from "./layout/layout-html";
import { BLOCK_SPECS } from "./layout/part-fields";
import { childIds, isPartType, pageIds, partProps, replaceBlockAt, slotsOf, walkBlocks, type BlockVisit, type PartType } from "./layout/parts";
import { insertOrdered, matches, setBlockShown } from "./layout/parts-view";
import { isPurchase, templateTypeOf, typesThatPrint, type DocumentCapability } from "./document-capabilities";
import { ROW_ALIGN_DEFAULT, ROW_PADDING_DEFAULT, ROW_PADDING_MAX, type TemplateSettings } from "./template-settings";

/** The registry version templates and document choices are stamped with. */
export const PRINT_FIELDS_VERSION = 3;

export type PrintGroup = "header" | "details" | "customer" | "lines" | "totals" | "body" | "footer" | "page";

export type PrintTarget =
  /** A show switch on blocks of these types (a single-block part's own props too, see PART_BLOCK). */
  | { kind: "prop"; blocks: readonly string[]; prop: string }
  /** A block printed or not ("Signature": your own signature); added to its home zone when missing. */
  | { kind: "block"; block: string; home?: { part: PartType; zone: string; slug: string } }
  /** A part (or the plain block it stands for) printed or not. */
  | { kind: "part"; part: PartType; placement?: "above" | "below" }
  /** A template setting. */
  | { kind: "setting"; key: "showPageNumbers" };

export type PrintField = {
  /** Stable, never reused: "company.address", "lines.discount". */
  key: string;
  label: string;
  /** Its name on purchase documents, where it is called something else (the tax date). */
  purchaseLabel?: string;
  /** Its name on single document types, where it is something else (the second date line of a receipt is its account). */
  typeLabels?: Readonly<Record<string, string>>;
  group: PrintGroup;
  /** Document types that can print it; absent = all. */
  types?: readonly string[];
  /**
   * Document types it is off on whatever the page shows (a delivery note's
   * amounts, a statement's signature), until the template turns it on for that type (typeFields) or
   * the document does: see applyTypeFields.
   */
  offByDefault?: readonly string[];
  /** Its value on a new template (the starting designs show it so). */
  default: boolean;
  /** The registry version that added it. */
  since: number;
  /** Its value on templates saved before `since` (absent: the page decides, as for every v1 field). */
  existing?: boolean;
  targets: readonly PrintTarget[];
  /** The Simple panel whose "show" ticks list it (with its group). */
  panel?: PartType | "page";
};

export const PRINT_GROUP_LABELS: Record<PrintGroup, string> = {
  header: "Header",
  details: "Number and dates",
  customer: "Customer",
  lines: "Lines",
  totals: "Totals",
  body: "Body",
  footer: "Footer",
  page: "Page",
};

/** The document types that can print something (one table: document-capabilities.ts). */
const only = (capability: DocumentCapability): readonly string[] => typesThatPrint(capability);

const prop = (blocks: readonly string[], name: string): PrintTarget => ({ kind: "prop", blocks, prop: name });
/** Stock documents say what moved, not what it is worth. */
const STOCK_DOCUMENTS = ["delivery-note", "goods-receipt"] as const;
/** Statements of account go out unsigned and without the aging. */
const STATEMENTS = ["customer-statement", "supplier-statement"] as const;
/** A payslip's earnings and deductions have a table of their own, without line numbers or columns to choose. */
const LINE_DOCUMENTS = only("document").filter((type) => type !== "payslip");
const EMPLOYEE_DOCUMENTS = only("employee");
/** Payroll documents say who the employee is, not how to reach them. */
const CONTACT_DOCUMENTS = [...only("document"), ...only("statement")].filter((type) => !EMPLOYEE_DOCUMENTS.includes(type));
/** Your details box first: where a template has one beside the customer, it is where your details print. */
const COMPANY = ["CompanyBox", "CompanyDetails"];

export const PRINT_FIELDS: readonly PrintField[] = [
  // Header
  { key: "header.logo", label: "Logo", group: "header", default: true, since: 1, targets: [{ kind: "block", block: "Logo", home: { part: "HeaderPart", zone: "left", slug: "logo" } }] },
  { key: "company.name", label: "Your name", group: "header", default: true, since: 1, targets: [prop(["CompanyDetails"], "showName")], panel: "HeaderPart" },
  { key: "company.address", label: "Your address", group: "header", default: true, since: 1, targets: [prop(COMPANY, "showAddress")], panel: "HeaderPart" },
  { key: "company.phone", label: "Your phone", group: "header", default: true, since: 1, targets: [prop(COMPANY, "showPhone")], panel: "HeaderPart" },
  { key: "company.email", label: "Your email", group: "header", default: true, since: 1, targets: [prop(COMPANY, "showEmail")], panel: "HeaderPart" },
  { key: "company.website", label: "Your website", group: "header", default: false, since: 1, targets: [prop(["CompanyDetails"], "showWebsite")], panel: "HeaderPart" },
  { key: "company.trn", label: "Your TRN", group: "header", default: true, since: 1, targets: [prop(COMPANY, "showTrn"), prop(["DocumentDetails"], "showSellerTrn")], panel: "HeaderPart" },
  { key: "header.title", label: "Title", group: "header", default: true, since: 1, targets: [{ kind: "block", block: "DocumentTitle", home: { part: "HeaderPart", zone: "center", slug: "title" } }] },
  // Number and dates
  { key: "details.number", label: "Number", group: "details", types: only("document"), default: true, since: 1, targets: [prop(["DocumentDetails"], "showNumber")], panel: "HeaderPart" },
  { key: "details.date", label: "Date", group: "details", default: true, since: 1, targets: [prop(["DocumentDetails"], "showDate")], panel: "HeaderPart" },
  { key: "details.supply-date", label: "Date of supply", purchaseLabel: "Tax date", group: "details", types: only("supplyDate"), default: true, since: 1, targets: [prop(["DocumentDetails"], "showSupplyDate")], panel: "HeaderPart" },
  // Asked for by the owner: printed on templates saved before it too (an exception to new fields being off there).
  { key: "details.supply-emirate", label: "Place of supply", group: "details", types: only("supplyEmirate"), default: true, since: 2, existing: true, targets: [prop(["DocumentDetails"], "showSupplyEmirate")], panel: "HeaderPart" },
  { key: "details.due", label: "Due or valid until", typeLabels: { "sales-receipt": "Account", "supplier-payment": "Account", payslip: "Pay period", "employee-advance": "Account" }, group: "details", types: only("secondDate"), default: true, since: 1, targets: [prop(["DocumentDetails"], "showDue")], panel: "HeaderPart" },
  { key: "details.revised", label: "Revised date", group: "details", types: only("revisions"), default: true, since: 1, targets: [prop(["DocumentDetails"], "showRevised")], panel: "HeaderPart" },
  { key: "details.references", label: "References", typeLabels: { "customer-statement": "Period and total due", "supplier-statement": "Period and total due", "sales-order": "Customer PO no.", "sales-proforma": "Customer PO no.", "sales-invoice": "Customer PO no." }, group: "details", default: true, since: 1, targets: [prop(["DocumentDetails"], "showReferences")], panel: "HeaderPart" },
  // Off wherever the page does not switch it on, as the next one: the customer looks for his own number.
  { key: "details.own-numbers", label: "Our quote and order numbers", group: "details", types: only("ownNumbers"), default: false, since: 3, targets: [prop(["DocumentDetails"], "showOwnNumbers")], panel: "HeaderPart" },
  // Off wherever the page does not switch it on (FLAGS_OFF_UNLESS_SET), so older templates need no new version.
  { key: "details.delivery-notes", label: "Delivery notes", group: "details", types: only("deliveryNotes"), default: false, since: 2, targets: [prop(["DocumentDetails"], "showDeliveryNotes")], panel: "HeaderPart" },
  // Customer
  { key: "party.address", label: "Customer address", typeLabels: Object.fromEntries(EMPLOYEE_DOCUMENTS.map((type) => [type, "Employee details"])), group: "customer", default: true, since: 1, targets: [prop(["Party"], "showAddress")], panel: "PartiesPart" },
  { key: "party.email", label: "Customer email", group: "customer", types: CONTACT_DOCUMENTS, default: true, since: 1, targets: [prop(["Party"], "showEmail")], panel: "PartiesPart" },
  { key: "party.phone", label: "Customer phone", group: "customer", types: CONTACT_DOCUMENTS, default: true, since: 1, targets: [prop(["Party"], "showPhone")], panel: "PartiesPart" },
  { key: "party.trn", label: "Customer TRN", group: "customer", types: only("buyerTrn"), default: true, since: 1, targets: [prop(["Party"], "showTrn")], panel: "PartiesPart" },
  { key: "party.custom-fields", label: "Custom fields", group: "customer", types: only("content"), default: true, since: 1, targets: [{ kind: "block", block: "CustomFields", home: { part: "PartiesPart", zone: "right", slug: "fields" } }], panel: "PartiesPart" },
  { key: "party.subject", label: "Subject", group: "customer", types: only("content"), default: true, since: 1, targets: [{ kind: "part", part: "SubjectPart" }] },
  // Lines (quantity, unit price and amount can be hidden for a lump-sum quote)
  { key: "lines.number", label: "Line numbers", group: "lines", types: LINE_DOCUMENTS, default: true, since: 1, targets: [prop(["LineItems"], "numbered")], panel: "LinesPart" },
  { key: "lines.quantity", label: "Quantity column", group: "lines", types: only("lineDetails"), default: true, since: 1, targets: [prop(["LineItems"], "showQuantity")], panel: "LinesPart" },
  { key: "lines.unit", label: "Unit column", group: "lines", types: only("lineDetails"), default: true, since: 1, targets: [prop(["LineItems"], "showUnit")], panel: "LinesPart" },
  { key: "lines.unit-price", label: "Unit price column", group: "lines", types: only("lineDetails"), offByDefault: STOCK_DOCUMENTS, default: true, since: 1, targets: [prop(["LineItems"], "showUnitPrice")], panel: "LinesPart" },
  { key: "lines.discount", label: "Discount column", group: "lines", types: only("discount"), default: true, since: 1, targets: [prop(["LineItems"], "showDiscount")], panel: "LinesPart" },
  { key: "lines.vat", label: "VAT column", group: "lines", types: only("tax"), default: true, since: 1, targets: [prop(["LineItems"], "showTax")], panel: "LinesPart" },
  { key: "lines.project", label: "Project column", group: "lines", types: only("lineDetails"), default: false, since: 1, targets: [prop(["LineItems"], "showProject")], panel: "LinesPart" },
  { key: "lines.amount", label: "Amount column", group: "lines", types: LINE_DOCUMENTS, offByDefault: STOCK_DOCUMENTS, default: true, since: 1, targets: [prop(["LineItems"], "showAmount")], panel: "LinesPart" },
  { key: "lines.notes", label: "Line notes", group: "lines", types: only("lineNotes"), default: true, since: 1, targets: [prop(["LineItems"], "showLineNotes")], panel: "LinesPart" },
  { key: "lines.custom-fields", label: "Line custom fields", group: "lines", types: only("lineDetails"), default: true, since: 1, targets: [prop(["LineItems"], "showLineCustomFields")], panel: "LinesPart" },
  // Prints wherever the page does not switch it off, so older templates need no new version: the law wants it on a tax invoice.
  { key: "lines.base-amount", label: "Amounts in AED", group: "lines", types: only("supplyEmirate"), default: true, since: 2, targets: [prop(["LineItems"], "showBaseAmount")], panel: "LinesPart" },
  { key: "statement.reference", label: "Reference column", group: "lines", types: only("statement"), default: true, since: 1, targets: [prop(["LineItems"], "showReference")], panel: "LinesPart" },
  { key: "statement.aging", label: "Aging", group: "lines", types: only("statement"), offByDefault: STATEMENTS, default: true, since: 1, targets: [prop(["LineItems"], "showAging")], panel: "LinesPart" },
  // Totals
  { key: "totals.totals", label: "Totals", group: "totals", types: only("document"), offByDefault: STOCK_DOCUMENTS, default: true, since: 1, targets: [{ kind: "part", part: "TotalsPart" }] },
  { key: "totals.words", label: "Amount in words", group: "totals", types: only("amountInWords"), default: true, since: 1, targets: [prop(["Totals"], "showInWords")], panel: "TotalsPart" },
  // Prints wherever the page does not switch it off, so older templates need no new version: an invoice sent again must not ask for what was paid.
  { key: "totals.paid", label: "Received and balance due", group: "totals", types: only("paid"), default: true, since: 3, targets: [prop(["Totals"], "showPaid")], panel: "TotalsPart" },
  { key: "totals.foreign", label: "Exchange rate and AED amounts", group: "totals", types: only("foreign"), default: true, since: 1, targets: [prop(["Totals"], "showForeign")], panel: "TotalsPart" },
  { key: "totals.reverse-charge", label: "Reverse charge statement", group: "totals", types: only("reverseCharge"), default: true, since: 1, targets: [prop(["Totals"], "showReverseCharge")], panel: "TotalsPart" },
  { key: "payslip.advances", label: "Advances", group: "totals", types: only("payslip"), default: true, since: 1, targets: [prop(["Totals"], "showAdvances")], panel: "TotalsPart" },
  { key: "payslip.payments", label: "Payments", group: "totals", types: only("payslip"), default: true, since: 1, targets: [prop(["Totals"], "showPayments")], panel: "TotalsPart" },
  { key: "payslip.year-to-date", label: "Year to date", group: "totals", types: only("payslip"), offByDefault: ["payslip"], default: true, since: 1, targets: [prop(["Totals"], "showYearToDate")], panel: "TotalsPart" },
  // Body
  { key: "body.sections-above", label: "Sections above the lines", group: "body", types: only("content"), default: true, since: 1, targets: [{ kind: "part", part: "SectionsPart", placement: "above" }] },
  { key: "body.sections-below", label: "Sections below the lines", group: "body", types: only("content"), default: true, since: 1, targets: [{ kind: "part", part: "SectionsPart", placement: "below" }] },
  { key: "body.bank", label: "Bank details", group: "body", types: only("bankAccount"), default: false, since: 1, targets: [{ kind: "part", part: "BankPart" }] },
  { key: "body.notes", label: "Notes", group: "body", types: only("document"), default: true, since: 1, targets: [{ kind: "part", part: "NotesPart" }] },
  { key: "body.terms", label: "Terms and conditions", group: "body", types: only("content"), default: true, since: 1, targets: [{ kind: "part", part: "TermsPart" }] },
  // Footer
  { key: "footer.signature", label: "Signature", group: "footer", offByDefault: STATEMENTS, default: true, since: 1, targets: [{ kind: "block", block: "Signature", home: { part: "FooterPart", zone: "right", slug: "signature" } }] },
  { key: "footer.signature-image", label: "Signature image", group: "footer", default: true, since: 1, targets: [prop(["Signature"], "showImage")], panel: "FooterPart" },
  // Page
  { key: "page.numbers", label: "Page numbers", group: "page", default: false, since: 1, targets: [{ kind: "setting", key: "showPageNumbers" }], panel: "page" },
];

// ---------------------------------------------------------------------------
// Print options: choices beside the fields (how much room table rows have, where their values sit,
// how a short document fills its page), set on the template and per
// document. The space between the page's parts is in layout/spacing.ts.

export type PrintOptionKey = "rowPadding" | "rowAlign" | "pageFill";

/** A number picked on a slider (`unit` names it in the readout). */
export type NumberPrintOption = { key: "rowPadding"; kind: "number"; label: string; min: number; max: number; unit: string; default: number };
/** One of a few named choices. */
export type ChoicePrintOption = { key: "rowAlign" | "pageFill"; kind: "choice"; label: string; choices: readonly { value: string; label: string }[]; default: string };
export type PrintOption = NumberPrintOption | ChoicePrintOption;
export type PrintOptionValue = number | string;

export const PRINT_OPTIONS: readonly PrintOption[] = [
  { key: "rowPadding", kind: "number", label: "Row height", min: 0, max: ROW_PADDING_MAX, unit: "px", default: ROW_PADDING_DEFAULT },
  {
    key: "rowAlign",
    kind: "choice",
    label: "Row alignment",
    choices: [
      { value: "top", label: "Top" },
      { value: "middle", label: "Middle" },
      { value: "bottom", label: "Bottom" },
    ],
    default: ROW_ALIGN_DEFAULT,
  },
  {
    key: "pageFill",
    kind: "choice",
    label: "Fill the page",
    choices: [
      { value: "none", label: "Off" },
      { value: "lines", label: "Stretch the line table" },
      { value: "footer", label: "Push the footer down" },
    ],
    default: "none",
  },
];

/** A document's own option choices (only those different from its template are stored). */
export type PrintOptionChoices = { rowPadding?: number; rowAlign?: string; pageFill?: string };

export const printOptionByKey = (key: string) => PRINT_OPTIONS.find((option) => option.key === key);

/**
 * A value an option can take, or undefined: a number option's number
 * rounded and kept within its range, a choice option's choice. Stored values
 * can hold anything; never throws.
 */
export function cleanPrintOptionValue(option: PrintOption, value: unknown): PrintOptionValue | undefined {
  if (option.kind === "number") return typeof value === "number" && Number.isFinite(value) ? Math.min(option.max, Math.max(option.min, Math.round(value))) : undefined;
  return typeof value === "string" && option.choices.some((choice) => choice.value === value) ? value : undefined;
}

/** An option's value on a template (its default when unset or unusable). */
export function printOptionValue(settings: TemplateSettings, option: PrintOption): PrintOptionValue {
  return cleanPrintOptionValue(option, settings[option.key]) ?? option.default;
}

/** How a value reads in the activity log: a number as it is ("9"), a choice by its name ("Stretch the line table"). */
export const printOptionValueLabel = (option: PrintOption, value: PrintOptionValue) =>
  option.kind === "number" ? String(value) : (option.choices.find((choice) => choice.value === value)?.label ?? String(value));

/** A template with one option set (the default is stored as unset, so the template prints as one saved before it). */
export function withPrintOption(settings: TemplateSettings, key: PrintOptionKey, value: unknown): TemplateSettings {
  const option = printOptionByKey(key);
  const clean = option ? cleanPrintOptionValue(option, value) : undefined;
  if (!option || clean === undefined) return settings;
  const next: Record<string, unknown> = { ...settings };
  if (clean === option.default) delete next[key];
  else next[key] = clean;
  return next as TemplateSettings;
}

/**
 * A template with a document's option choices applied. Unknown keys and
 * values are ignored (stored choices can hold anything); custom HTML
 * templates have no options. Never throws.
 */
export function applyPrintOptions(settings: TemplateSettings, choices: unknown): TemplateSettings {
  if (settings.templateType !== "layout" || !choices || typeof choices !== "object" || Array.isArray(choices)) return settings;
  let next = settings;
  for (const option of PRINT_OPTIONS) {
    const value = (choices as Record<string, unknown>)[option.key];
    if (cleanPrintOptionValue(option, value) !== undefined) next = withPrintOption(next, option.key, value);
  }
  return next;
}

/** Keys of fields that were removed: never used again for another field. */
export const RETIRED_PRINT_FIELD_KEYS: readonly string[] = [];

/** The block type each single-block part stands for: a prop of "LineItems" is also the Lines part's option. */
export const PART_BLOCK: Partial<Record<PartType, string>> = {
  SubjectPart: "Subject",
  SectionsPart: "Sections",
  LinesPart: "LineItems",
  TotalsPart: "Totals",
  BankPart: "BankDetails",
  NotesPart: "Notes",
  TermsPart: "Terms",
};

/** Who a document type is addressed to. */
const partyWord = (documentType?: string | null) => (documentType && EMPLOYEE_DOCUMENTS.includes(documentType) ? "Employee" : isPurchase(documentType) ? "Supplier" : "Customer");

/** A field's name for a document type (the customer is the supplier on purchase documents, the date of supply their tax date). */
export function fieldLabel(field: PrintField, documentType?: string | null): string {
  if (!documentType) return field.label;
  return field.typeLabels?.[templateTypeOf(documentType)] ?? (isPurchase(documentType) ? field.purchaseLabel : undefined) ?? field.label.replace(/^Customer/, partyWord(documentType));
}

/** A group's name for a document type (the customer is the supplier on purchase documents). */
export function groupLabel(group: PrintGroup, documentType?: string | null): string {
  return group === "customer" ? partyWord(documentType) : PRINT_GROUP_LABELS[group];
}

/** Fields in their groups, in registry order (the template's Fields list and a document's popover). */
export function groupedFields(fields: readonly PrintField[]): { group: PrintGroup; fields: PrintField[] }[] {
  return (Object.keys(PRINT_GROUP_LABELS) as PrintGroup[]).map((group) => ({ group, fields: fields.filter((field) => field.group === group) })).filter((entry) => entry.fields.length > 0);
}

export type FieldGroupSummary = {
  group: PrintGroup;
  fields: PrintField[];
  /** Fields of the group not printed. */
  hidden: number;
  /** Fields of the group set differently from the template (a document's own choices). */
  changed: number;
  /** Open when the list is first shown: the first group, and every group with a change. */
  open: boolean;
};

/** The groups of a Fields list with what their headings show: hidden fields, changes, open or closed at first. */
export function fieldGroupSummaries(fields: readonly PrintField[], shown: (key: string) => boolean, changed: (key: string) => boolean = () => false): FieldGroupSummary[] {
  return groupedFields(fields).map(({ group, fields: list }, index) => {
    const changes = list.filter((field) => changed(field.key)).length;
    return { group, fields: list, hidden: list.filter((field) => !shown(field.key)).length, changed: changes, open: index === 0 || changes > 0 };
  });
}

/** Not offered while other currencies are off; it only ever prints on a document in one, and still does. */
export const CURRENCY_PRINT_FIELD = "totals.foreign";

export const printFieldByKey = (key: string, registry: readonly PrintField[] = PRINT_FIELDS) => registry.find((field) => field.key === key);

/** Whether a field can print on a document type (null: any type). */
export const fieldForType = (field: PrintField, documentType: string | null | undefined) => !documentType || !field.types || field.types.includes(templateTypeOf(documentType));

/** Whether a field can print on any of these document types (null: all documents). */
export const fieldForTypes = (field: PrintField, documentTypes: readonly string[] | null) => !documentTypes || !field.types || documentTypes.some((type) => field.types!.includes(type));

/** Fields added after `version` whose value on older templates is decided for them (named when such a template is first saved). */
export function fieldsAddedSince(version: number, registry: readonly PrintField[] = PRINT_FIELDS): PrintField[] {
  return registry.filter((field) => field.since > version && field.existing !== undefined);
}

// ---------------------------------------------------------------------------
// Reading and writing the page

type Page = LayoutItem[];
type Props = Record<string, unknown>;
type Entry = BlockVisit;

/** The page with each block passed through `fn` (slots first), as deep as walkBlocks reads. */
function mapPage(items: unknown, fn: (item: LayoutItem) => LayoutItem, depth = 0): Page {
  return layoutItems(items).map((item) => {
    let next = item;
    if (depth < MAX_NESTING) {
      const slots = slotsOf(item.type).filter((slot) => Array.isArray(item.props[slot]));
      if (slots.length) next = { ...item, props: { ...item.props, ...Object.fromEntries(slots.map((slot) => [slot, mapPage(item.props[slot], fn, depth + 1)])) } };
    }
    return fn(next);
  });
}

/** Whether an item carries a prop target's switch: a block of one of its types, or the part standing for one. */
function propHolder(item: LayoutItem, blocks: readonly string[]): boolean {
  if (isPartType(item.type)) {
    const block = PART_BLOCK[item.type];
    return Boolean(block && blocks.includes(block));
  }
  return blocks.some((type) => matches(item, type));
}

function readProp(item: LayoutItem, name: string): boolean {
  if (isPartType(item.type)) return (partProps(item.type, item.props) as unknown as Props)[name] === true;
  return shownFlag(item.type, item.props, name);
}

const placementOf = (item: LayoutItem): "above" | "below" => (item.props.placement === "below" ? "below" : "above");

/** Whether an item is a part target's part, or the plain block standing for it. */
function partHolder(item: LayoutItem, target: Extract<PrintTarget, { kind: "part" }>): boolean {
  const ofType = item.type === target.part || item.type === PART_BLOCK[target.part];
  return ofType && (!target.placement || placementOf(item) === target.placement);
}

const blockHolder = (item: LayoutItem, block: string) => !isPartType(item.type) && matches(item, block);
const withProp = (item: LayoutItem, name: string, value: unknown): LayoutItem => ({ ...item, props: { ...item.props, [name]: value } });

export type FieldState = {
  /** Prints now. */
  on: boolean;
  /** The page has somewhere for it to print: a block or part that prints, or one that would print if shown, or a home to add it to. */
  available: boolean;
};

/** The places a target could print: holders whose own holders print (a block inside a hidden part has nowhere to print). */
function places(target: Exclude<PrintTarget, { kind: "setting" }>, entries: Entry[]): Entry[] {
  if (target.kind === "prop") return entries.filter((entry) => entry.visible && propHolder(entry.item, target.blocks));
  if (target.kind === "block") return entries.filter((entry) => entry.holderVisible && blockHolder(entry.item, target.block));
  return entries.filter((entry) => entry.holderVisible && partHolder(entry.item, target));
}

/** The visible top-level part a block target is added to when the page has none of it. */
function homeOf(target: Extract<PrintTarget, { kind: "block" }>, page: Page): number {
  return target.home ? page.findIndex((item) => item.type === target.home!.part && !isHidden(item)) : -1;
}

function targetState(target: PrintTarget, entries: Entry[], page: Page, settings: TemplateSettings): FieldState {
  if (target.kind === "setting") return { on: settings.showPageNumbers === true, available: true };
  const found = places(target, entries);
  if (target.kind === "prop") return { on: found.some((entry) => readProp(entry.item, target.prop)), available: found.length > 0 };
  const available = found.length > 0 || (target.kind === "block" && homeOf(target, page) >= 0);
  return { on: found.some((entry) => entry.visible), available };
}

const pageOf = (settings: TemplateSettings): Page => (settings.templateType === "layout" ? layoutItems(parseLayout(settings.layout).content) : []);

/**
 * What each field shows on a template (for one document type, or every field
 * when null). Custom HTML templates have no fields. Never throws.
 */
export function fieldStates(settings: TemplateSettings, documentType: string | null, registry: readonly PrintField[] = PRINT_FIELDS): Record<string, FieldState> {
  if (settings.templateType !== "layout") return {};
  const page = pageOf(settings);
  const entries = walkBlocks(page);
  const states: Record<string, FieldState> = {};
  for (const field of registry) {
    if (!fieldForType(field, documentType)) continue;
    const each = field.targets.map((target) => targetState(target, entries, page, settings));
    states[field.key] = { on: each.some((state) => state.on), available: each.some((state) => state.available) };
  }
  return states;
}

/** Adds a missing block to its home zone in a visible home part (custom fields go beside the customer, as Simple adds them). */
function addAtHome(page: Page, target: Extract<PrintTarget, { kind: "block" }>): Page {
  const index = homeOf(target, page);
  const home = target.home;
  if (index < 0 || !home) return page;
  const part = page[index];
  const partId = typeof part.props.id === "string" && part.props.id ? part.props.id : `${part.type}-${index}`;
  if (home.part === "PartiesPart" && target.block === "CustomFields") return setBlockShown(page, partId, target.block, true);
  const created: LayoutItem = { type: target.block, props: { id: childIds(partId, pageIds(page))(home.slug), ...(BLOCK_SPECS[target.block]?.defaults ?? {}) } };
  const list = layoutItems(part.props[home.zone]);
  const zone = home.part === "HeaderPart" ? insertOrdered(list, created) : [...list, created];
  return page.map((item, i) => (i === index ? { ...item, props: { ...item.props, [home.zone]: zone } } : item));
}

/**
 * The one holder turning a prop target on sets: the first that prints, by
 * the target's order of block types (your details box before your details),
 * then page order. Setting only one keeps a value from printing twice.
 */
function holderToSet(target: Extract<PrintTarget, { kind: "prop" }>, entries: Entry[]): Entry | null {
  const printing = places(target, entries);
  for (const block of target.blocks) {
    const found = printing.find((entry) => propHolder(entry.item, [block]));
    if (found) return found;
  }
  return null;
}

/** Whether turning a field on can use this target. */
function usable(target: PrintTarget, entries: Entry[], page: Page): boolean {
  if (target.kind === "setting") return true;
  return places(target, entries).length > 0 || (target.kind === "block" && homeOf(target, page) >= 0);
}

function setTarget(page: Page, settings: TemplateSettings, target: PrintTarget, on: boolean): { page: Page; settings: TemplateSettings } {
  if (target.kind === "setting") return { page, settings: { ...settings, [target.key]: on } };
  if (target.kind === "prop") {
    if (!on) return { page: mapPage(page, (item) => (propHolder(item, target.blocks) ? withProp(item, target.prop, false) : item)), settings };
    const holder = holderToSet(target, walkBlocks(page));
    return { page: holder ? replaceBlockAt(page, holder.path, withProp(holder.item, target.prop, true)) : page, settings };
  }
  const holds = (item: LayoutItem) => (target.kind === "block" ? blockHolder(item, target.block) : partHolder(item, target));
  if (!on) return { page: mapPage(page, (item) => (holds(item) ? hideBlock(item) : item)), settings };
  // Shown again: the first that could print (nothing to do when one already prints).
  const found = places(target, walkBlocks(page));
  if (found.some((entry) => entry.visible)) return { page, settings };
  if (found.length) return { page: replaceBlockAt(page, found[0].path, showBlock(found[0].item)), settings };
  return { page: target.kind === "block" ? addAtHome(page, target) : page, settings };
}

/**
 * A template with some fields set: `choices` maps field keys to shown or
 * hidden. Unknown keys and anything not true or false are ignored (stored
 * choices can hold anything); custom HTML templates are returned as they are.
 * Never throws.
 */
export function applyFieldChoices(settings: TemplateSettings, choices: unknown, registry: readonly PrintField[] = PRINT_FIELDS): TemplateSettings {
  if (settings.templateType !== "layout" || !choices || typeof choices !== "object" || Array.isArray(choices)) return settings;
  const given = choices as Record<string, unknown>;
  const fields = registry.filter((field) => Object.hasOwn(given, field.key) && typeof given[field.key] === "boolean");
  if (!fields.length) return settings;
  const layout = parseLayout(settings.layout);
  let page = layoutItems(layout.content);
  let next = settings;
  for (const field of fields) {
    const on = given[field.key] as boolean;
    if (!on) {
      for (const target of field.targets) ({ page, settings: next } = setTarget(page, next, target, false));
      continue;
    }
    const entries = walkBlocks(page);
    // Already printing: nothing to set (setting another holder would print it twice).
    if (field.targets.some((candidate) => targetState(candidate, entries, page, next).on)) continue;
    const target = field.targets.find((candidate) => usable(candidate, entries, page));
    if (target) ({ page, settings: next } = setTarget(page, next, target, true));
  }
  return { ...next, layout: { ...layout, content: page } as TemplateSettings["layout"] };
}

/**
 * A template saved at an older registry version (`fieldsVersion`, absent: 0)
 * with each field added since set to its `existing` value. Templates at the
 * current version are returned as they are.
 */
export function applyFieldVersion(settings: TemplateSettings, registry: readonly PrintField[] = PRINT_FIELDS, version: number = PRINT_FIELDS_VERSION): TemplateSettings {
  const from = typeof settings.fieldsVersion === "number" ? settings.fieldsVersion : 0;
  if (from >= version) return settings;
  const choices = Object.fromEntries(registry.filter((field) => field.since > from && field.since <= version && field.existing !== undefined).map((field) => [field.key, field.existing]));
  return Object.keys(choices).length ? applyFieldChoices(settings, choices, registry) : settings;
}

// ---------------------------------------------------------------------------
// Fields with a default of their own on some document types (offByDefault)

/** The fields a document type has a value of its own for (by default, or set in the template), with what the template prints of them on it. */
function typeFieldChoices(settings: TemplateSettings, documentType: string): Record<string, boolean> {
  const own = settings.typeFields?.[documentType] ?? {};
  return { ...Object.fromEntries(PRINT_FIELDS.filter((field) => field.offByDefault?.includes(documentType)).map((field) => [field.key, own[field.key] === true])), ...own };
}

/** What the built-in design shows on some document types only: where to pay, on what asks for money. */
export const BUILTIN_TYPE_FIELDS: NonNullable<TemplateSettings["typeFields"]> = { "sales-invoice": { "body.bank": true }, "sales-proforma": { "body.bank": true } };

/**
 * A template as one document type prints it: the fields that are off by
 * default on the type are hidden, unless the template turned them on for it
 * (typeFields). Every print path starts from this (template-service.ts
 * settingsOf); a document's own field choices apply after it.
 */
export function applyTypeFields(settings: TemplateSettings, documentType: string): TemplateSettings {
  return applyFieldChoices(settings, typeFieldChoices(settings, documentType));
}

/**
 * A template with fields ticked while it is shown as one document type (the
 * editor): a field with a default of its own on that type is set for the
 * type alone, any other on the page, for every document type.
 */
export function setTemplateFields(settings: TemplateSettings, documentType: string, choices: Record<string, boolean>): TemplateSettings {
  const own = typeFieldChoices(settings, documentType);
  const [forType, onPage] = [true, false].map((ofType) => Object.fromEntries(Object.entries(choices).filter(([key]) => Object.hasOwn(own, key) === ofType)));
  const next = applyFieldChoices(settings, onPage);
  if (!Object.keys(forType).length) return next;
  return { ...next, typeFields: { ...next.typeFields, [documentType]: { ...next.typeFields?.[documentType], ...forType } } };
}

/** The field that shows or hides a whole part on a document type with a value of its own for it (delivery note totals, an invoice's bank details), or null. */
export function typeFieldOfPart(partType: string, documentType: string, settings?: TemplateSettings): string | null {
  const own = settings?.typeFields?.[documentType] ?? {};
  return PRINT_FIELDS.find((field) => (field.offByDefault?.includes(documentType) || Object.hasOwn(own, field.key)) && field.targets.some((target) => target.kind === "part" && target.part === partType))?.key ?? null;
}

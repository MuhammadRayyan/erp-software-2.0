/** What each CSV import reads. Shared by the import dialog (labels, template) and the server. */

export const IMPORT_TYPES = ["customers", "suppliers", "inventory_items", "opening_balances"] as const;
export type ImportType = (typeof IMPORT_TYPES)[number];

export const MAX_IMPORT_ROWS = 2_000;
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
export const IMPORT_TOO_LARGE = "The file must be 5 MB or smaller.";

/** How a cell is read before it goes to the record's own form schema. */
export type ImportFieldKind =
  | "text" | "multiline" | "amount" | "quantity" | "date" | "days" | "active"
  | "country" | "itemType" | "unit" | "salesAccount" | "assetAccount" | "expenseAccount";

export type ImportField = {
  /** The input field it fills. */
  key: string;
  /** Also its heading in the template. */
  label: string;
  kind: ImportFieldKind;
  required?: boolean;
  /** Other headings it goes by, best first (case, spaces and punctuation don't count). */
  headings: string[];
  /** Left out of the template: another way to write the same thing. */
  notInTemplate?: boolean;
};

export type ImportDefinition = {
  /** "customers", in lists of what happens. */
  noun: string;
  singular: string;
  fields: ImportField[];
};

const STATUS: ImportField = { key: "isActive", label: "Status", kind: "active", headings: ["active"] };

const partyFields = (party: "Customer" | "Supplier", names: string[]): ImportField[] => [
  { key: "name", label: `${party} name`, kind: "text", required: true, headings: [party, "name", ...names, "display name", "contact name", "company name", "business name"] },
  { key: "email", label: "Email", kind: "text", headings: ["email id", "email address", "mail"] },
  { key: "phone", label: "Phone", kind: "text", headings: ["phone number", "telephone", "tel", "mobile", "mobile phone", "mobile number", "contact number"] },
  { key: "trn", label: "TRN", kind: "text", headings: ["tax registration number", "trn number", "trn no", "vat number", "vat no", "vat registration number", "tax id", "tax number"] },
  { key: "addressLine1", label: "Address line 1", kind: "text", headings: ["address", "address 1", "billing address", "billing street", "street"] },
  { key: "addressLine2", label: "Address line 2", kind: "text", headings: ["address 2", "billing street 2", "billing address 2", "street 2"] },
  { key: "city", label: "City", kind: "text", headings: ["billing city", "town"] },
  { key: "countrySubdivision", label: "Emirate or region", kind: "text", headings: ["emirate", "state", "region", "billing state", "province"] },
  { key: "postalCode", label: "Postal code", kind: "text", headings: ["postcode", "zip", "zip code", "billing code", "po box"] },
  { key: "countryCode", label: "Country", kind: "country", headings: ["billing country", "country code"] },
  { key: "legalRegistrationIdentifier", label: "Legal registration number", kind: "text", headings: ["trade licence", "trade license", "trade licence number", "trade license number", "trade licence no", "trade license no", "registration number"] },
  { key: "paymentTermsDays", label: "Payment terms (days)", kind: "days", headings: ["payment terms", "terms", "credit days"] },
];

const PRICE_HEADINGS = ["sale price", "selling price", "unit price", "price", "rate", "selling rate", "sales rate", "default sales unit price"];

export const IMPORT_DEFINITIONS: Record<ImportType, ImportDefinition> = {
  customers: {
    noun: "customers", singular: "customer",
    fields: [
      ...partyFields("Customer", ["client", "client name"]),
      { key: "creditLimit", label: "Credit limit", kind: "amount", headings: [] },
      { key: "deliveryAddress", label: "Delivery address", kind: "multiline", headings: ["shipping address", "ship to"] },
      STATUS,
    ],
  },
  suppliers: {
    noun: "suppliers", singular: "supplier",
    fields: [
      ...partyFields("Supplier", ["vendor", "vendor name"]),
      { key: "notes", label: "Notes", kind: "multiline", headings: ["note", "remarks"] },
      STATUS,
    ],
  },
  inventory_items: {
    noun: "items", singular: "item",
    fields: [
      { key: "sku", label: "SKU", kind: "text", headings: ["item code", "product code", "stock code", "part number", "item number", "code"] },
      { key: "name", label: "Item name", kind: "text", required: true, headings: ["name", "item", "product name", "product"] },
      { key: "description", label: "Description", kind: "multiline", headings: ["item description", "sales description"] },
      { key: "unitId", label: "Unit", kind: "unit", headings: ["unit name", "unit of measure", "uom", "usage unit", "unit code"] },
      { key: "itemType", label: "Item type", kind: "itemType", headings: ["product type", "type"] },
      { key: "hsCode", label: "HS code", kind: "text", headings: ["hsn", "hsn code", "hsn/sac", "harmonized code"] },
      { key: "serviceAccountingCode", label: "Service accounting code", kind: "text", headings: ["sac"] },
      { key: "salesPrice", label: "Sales price", kind: "amount", headings: PRICE_HEADINGS },
      { key: "purchasePrice", label: "Purchase price", kind: "amount", headings: ["purchase rate", "cost price", "purchase cost", "buying price", "cost", "default purchase unit price"] },
      { key: "salesAccountId", label: "Sales account", kind: "salesAccount", headings: ["income account", "account"] },
      { key: "costOfSalesAccountId", label: "Cost of sales account", kind: "expenseAccount", headings: ["cost of sales", "cogs account", "cost of goods sold account", "purchase account", "expense account"] },
      { key: "inventoryAssetAccountId", label: "Inventory account", kind: "assetAccount", headings: ["inventory asset", "inventory asset account", "asset account"] },
      { key: "openingQuantity", label: "Opening quantity", kind: "quantity", headings: ["opening stock", "opening qty", "quantity on hand", "qty on hand", "stock on hand", "on hand", "quantity", "qty"] },
      { key: "openingUnitCost", label: "Opening unit cost", kind: "amount", headings: ["unit cost", "average cost", "avg cost", "opening cost", "opening rate"] },
      { key: "openingDate", label: "Opening date", kind: "date", headings: ["opening stock date", "as of date"] },
      STATUS,
    ],
  },
  opening_balances: {
    noun: "opening balances", singular: "opening balance",
    fields: [
      { key: "account", label: "Account", kind: "text", required: true, headings: ["account name", "ledger", "ledger name", "ledger account", "particulars", "name"] },
      { key: "debit", label: "Debit", kind: "amount", headings: ["dr", "debit amount", "debit balance", "net debit", "opening debit"] },
      { key: "credit", label: "Credit", kind: "amount", headings: ["cr", "credit amount", "credit balance", "net credit", "opening credit"] },
      { key: "amount", label: "Amount (credits negative)", kind: "amount", notInTemplate: true, headings: ["amount", "balance", "opening balance", "net balance"] },
    ],
  },
};

/** Field → position of its column in the file. */
export type ImportMapping = Record<string, number>;

const headingKey = (heading: string) => heading.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Matches the file's headings to the fields; each column is used once. */
export function matchHeadings(type: ImportType, headings: string[]): ImportMapping {
  const keys = headings.map(headingKey);
  const mapping: ImportMapping = {};
  const used = new Set<number>();
  // Exact labels first, so "Address line 1" is never taken by a looser heading.
  for (const names of [(field: ImportField) => [field.label], (field: ImportField) => field.headings]) {
    for (const field of IMPORT_DEFINITIONS[type].fields) {
      if (field.key in mapping) continue;
      const column = names(field).map((name) => keys.findIndex((key, index) => key === headingKey(name) && !used.has(index))).find((index) => index >= 0);
      if (column === undefined) continue;
      mapping[field.key] = column;
      used.add(column);
    }
  }
  // A balance column beside debits and credits repeats them.
  if (type === "opening_balances" && ("debit" in mapping || "credit" in mapping)) delete mapping.amount;
  return mapping;
}

/** Why the chosen columns can't be read, or null. */
export function mappingProblem(type: ImportType, mapping: ImportMapping): string | null {
  const missing = IMPORT_DEFINITIONS[type].fields.find((field) => field.required && !(field.key in mapping));
  if (missing) return `Choose the ${missing.label} column.`;
  if (type === "opening_balances" && !["debit", "credit", "amount"].some((key) => key in mapping)) return "Choose the Debit and Credit columns, or one Amount column.";
  const columns = Object.values(mapping);
  return new Set(columns).size === columns.length ? null : "Each column of the file can be used once.";
}

export type ImportRow = {
  /** Its row number in the file. */
  row: number;
  result: "add" | "skip" | "problem";
  /** Why it is skipped, or each problem in it. */
  notes: string[];
  /** What the file says, by field. */
  cells: Record<string, string>;
};

/** The file's columns and how they matched, before anything is checked. */
export type ImportFile = { headings: string[]; mapping: ImportMapping; rowCount: number; /** Opening balances: the date they are entered on. */ date?: string };

export type ImportResult = {
  rows: ImportRow[];
  added: number;
  skipped: number;
  problems: number;
  /** Something about the file as a whole, such as debits that don't equal credits. */
  note?: string;
  /** False for a preview, and when a problem kept every row out. */
  imported: boolean;
};

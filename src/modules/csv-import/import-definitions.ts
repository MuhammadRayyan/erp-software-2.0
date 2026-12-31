/** What each CSV import reads. Shared by the import dialog (labels, template) and the server. */

export const IMPORT_TYPES = ["customers", "suppliers", "inventory_items", "employees", "opening_balances"] as const;
export type ImportType = (typeof IMPORT_TYPES)[number];

export const MAX_IMPORT_ROWS = 2_000;
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
export const IMPORT_TOO_LARGE = "The file must be 5 MB or smaller.";

/** How a cell is read before it goes to the record's own form schema. */
export type ImportFieldKind =
  | "text" | "multiline" | "amount" | "quantity" | "date" | "days" | "active"
  | "country" | "itemType" | "unit" | "salesAccount" | "assetAccount" | "expenseAccount"
  | "salaryAmount" | "payMethod" | "department" | "leaveDays" | "yesNo";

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
const EMAIL_HEADINGS = ["email id", "email address", "mail"];
const PHONE_HEADINGS = ["phone number", "telephone", "tel", "mobile", "mobile phone", "mobile number", "contact number"];
const NOTES_HEADINGS = ["note", "remarks"];

const partyFields = (party: "Customer" | "Supplier", names: string[]): ImportField[] => [
  { key: "name", label: `${party} name`, kind: "text", required: true, headings: [party, "name", ...names, "display name", "contact name", "company name", "business name"] },
  { key: "email", label: "Email", kind: "text", headings: EMAIL_HEADINGS },
  { key: "phone", label: "Phone", kind: "text", headings: PHONE_HEADINGS },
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
      { key: "notes", label: "Notes", kind: "multiline", headings: NOTES_HEADINGS },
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
      { key: "trackStock", label: "Track stock", kind: "yesNo", headings: ["track inventory", "stock tracked", "inventory tracked", "track quantity"] },
      { key: "openingQuantity", label: "Opening quantity", kind: "quantity", headings: ["opening stock", "opening qty", "quantity on hand", "qty on hand", "stock on hand", "on hand", "quantity", "qty"] },
      { key: "openingUnitCost", label: "Opening unit cost", kind: "amount", headings: ["unit cost", "average cost", "avg cost", "opening cost", "opening rate"] },
      { key: "openingDate", label: "Opening date", kind: "date", headings: ["opening stock date", "as of date"] },
      STATUS,
    ],
  },
  employees: {
    noun: "employees", singular: "employee",
    fields: [
      { key: "name", label: "Employee name", kind: "text", required: true, headings: ["employee", "name", "full name", "staff name", "worker name", "display name"] },
      { key: "code", label: "Employee ID", kind: "text", headings: ["employee number", "employee no", "employee code", "emp id", "emp no", "emp code", "staff id", "staff number", "staff no", "staff code", "personnel number", "code", "id"] },
      { key: "designation", label: "Designation", kind: "text", headings: ["job title", "position", "title", "role", "occupation", "profession"] },
      { key: "department", label: "Department", kind: "department", headings: ["department name", "dept", "division", "section"] },
      { key: "nationality", label: "Nationality", kind: "text", headings: ["citizenship"] },
      { key: "joiningDate", label: "Joining date", kind: "date", headings: ["date of joining", "join date", "joined", "joined on", "doj", "hire date", "date of hire", "start date", "employment date"] },
      // Not "end date" (of a contract) or "resignation date" (the day notice was given).
      { key: "leavingDate", label: "Leaving date", kind: "date", headings: ["last working day", "last working date", "date of leaving", "leaving", "left on", "termination date"] },
      { key: "annualLeaveLeft", label: "Annual leave left", kind: "leaveDays", headings: ["annual leave left days", "annual leave balance", "leave balance", "leave left", "remaining leave", "remaining annual leave", "annual leave days left"] },
      { key: "annualLeaveOn", label: "Annual leave left on", kind: "date", headings: ["annual leave left as of", "leave balance date", "leave balance on", "leave balance as of"] },
      // Not "gratuity" alone: that is mostly an amount.
      { key: "gratuityEligible", label: "Gets gratuity", kind: "yesNo", headings: ["gratuity eligible", "eligible for gratuity", "entitled to gratuity", "gets end of service gratuity"] },
      { key: "phone", label: "Phone", kind: "text", headings: PHONE_HEADINGS },
      { key: "email", label: "Email", kind: "text", headings: [...EMAIL_HEADINGS, "work email"] },
      { key: "basicSalary", label: "Basic salary", kind: "salaryAmount", headings: ["basic", "basic pay", "basic wage"] },
      { key: "housingAllowance", label: "Housing allowance", kind: "salaryAmount", headings: ["housing", "house rent allowance", "hra", "accommodation allowance", "accommodation"] },
      { key: "transportAllowance", label: "Transport allowance", kind: "salaryAmount", headings: ["transport", "transportation allowance", "transportation", "conveyance allowance", "conveyance", "car allowance"] },
      { key: "otherAllowance", label: "Other allowance", kind: "salaryAmount", headings: ["other allowances", "allowance", "allowances"] },
      { key: "payMethod", label: "Paid by", kind: "payMethod", headings: ["pay method", "payment method", "payment mode", "mode of payment", "salary paid by"] },
      { key: "iban", label: "IBAN", kind: "text", headings: ["iban number", "iban no", "account number", "account no", "bank account number", "bank account no", "bank account"] },
      { key: "bankRoutingCode", label: "Bank routing code", kind: "text", headings: ["routing code", "routing number", "bank code", "agent id"] },
      { key: "molPersonId", label: "MOHRE person ID", kind: "text", headings: ["mohre id", "mohre number", "mol id", "mol person id", "mol number", "mol no", "person id", "labour card number", "labour card no", "labour card", "labor card number", "labor card no", "labor card"] },
      { key: "emiratesId", label: "Emirates ID", kind: "text", headings: ["emirates id number", "emirates id no", "eid", "eid number", "eid no"] },
      { key: "emiratesIdExpiry", label: "Emirates ID expiry", kind: "date", headings: ["emirates id expiry date", "eid expiry", "eid expiry date"] },
      { key: "passport", label: "Passport", kind: "text", headings: ["passport number", "passport no"] },
      { key: "passportExpiry", label: "Passport expiry", kind: "date", headings: ["passport expiry date"] },
      { key: "visa", label: "Visa", kind: "text", headings: ["visa number", "visa no", "residence visa", "residence visa number"] },
      { key: "visaExpiry", label: "Visa expiry", kind: "date", headings: ["visa expiry date", "residence visa expiry"] },
      { key: "notes", label: "Notes", kind: "multiline", headings: NOTES_HEADINGS },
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
  /** Units of the file that are none of the business's, and those to choose from: each is chosen once for all its rows. */
  units?: { words: string[]; options: { value: string; label: string }[] };
  /** False for a preview, and when a problem kept every row out. */
  imported: boolean;
};

/** What the page of a receipt, payment or refund says and links to. */
export type SettlementViewConfig = {
  /** Its pages inside the business. */
  basePath: string;
  /** PDF document type. */
  pdfType: "sales-receipt" | "supplier-payment" | "customer-refund" | "supplier-refund";
  /** Title-case name in buttons and dialogs ("Receipt", "Supplier Payment"). */
  documentType: string;
  /** Short title-case noun for buttons ("Receipt", "Payment"). */
  shortNoun: string;
  /** Lower-case nouns for sentences and lists. */
  noun: string;
  /** Longer lower-case name for messages ("receipt", "supplier payment"). */
  longNoun: string;
  /** Toast after posting. */
  postedMessage: string;
  /** What voiding does to the documents it settles or pays back; their numbers follow. */
  voidEffect: string;
};

export const RECEIPT_CONFIG: SettlementViewConfig = {
  basePath: "/sales/receipts",
  pdfType: "sales-receipt",
  documentType: "Receipt",
  shortNoun: "Receipt",
  noun: "receipt",
  longNoun: "receipt",
  postedMessage: "Receipt posted",
  voidEffect: "These invoices open again",
};

export const SUPPLIER_PAYMENT_CONFIG: SettlementViewConfig = {
  basePath: "/purchases/payments",
  pdfType: "supplier-payment",
  documentType: "Payment",
  shortNoun: "Payment",
  noun: "payment",
  longNoun: "payment",
  postedMessage: "Payment posted",
  voidEffect: "These purchase invoices open again",
};

const REFUND = {
  documentType: "Refund",
  shortNoun: "Refund",
  noun: "refund",
  longNoun: "refund",
  postedMessage: "Refund posted",
  voidEffect: "The credit comes back on",
};

export const REFUND_CONFIG: Record<"customer" | "supplier", SettlementViewConfig> = {
  customer: { ...REFUND, basePath: "/sales/refunds", pdfType: "customer-refund" },
  supplier: { ...REFUND, basePath: "/purchases/refunds", pdfType: "supplier-refund" },
};

/** Whose money a row of the Receipts or Payments list is, and the module that shows it. */
export const MONEY_KINDS = [
  { value: "customer", label: "Customer", plural: "Customers", module: "sales" },
  { value: "supplier", label: "Supplier", plural: "Suppliers", module: "purchases" },
  { value: "other", label: "Other", plural: "Other", module: "banking" },
] as const;
export type MoneyKind = (typeof MONEY_KINDS)[number]["value"];

/**
 * Whom a new receipt can come from and a new payment go to. What employees get
 * and pay back stays in payroll's own lists: more people see the two lists
 * here than may see pay.
 */
export const MONEY_FORM_KINDS = [...MONEY_KINDS, { value: "employee", label: "Employee", module: "payroll" }] as const;
export type MoneyFormKind = (typeof MONEY_FORM_KINDS)[number]["value"];

/** What differs between the Receipts and the Payments list. Column ids and storage keys are kept from when each held one kind. */
export const MONEY_LISTS = {
  receipts: {
    basePath: "/sales/receipts",
    noun: "receipt",
    nounPlural: "receipts",
    numberHeader: "Receipt",
    partyHeader: "From",
    ids: { number: "receipt_number", party: "customer_name" },
    storageKey: "sales-receipts",
    /** The pages of each kind's documents. */
    pages: { customer: "/sales/receipts", supplier: REFUND_CONFIG.supplier.basePath, other: "/banking/transactions" },
  },
  payments: {
    basePath: "/purchases/payments",
    noun: "payment",
    nounPlural: "payments",
    numberHeader: "Payment",
    partyHeader: "To",
    ids: { number: "payment_number", party: "supplier_name" },
    storageKey: "purchase-payments",
    pages: { customer: REFUND_CONFIG.customer.basePath, supplier: "/purchases/payments", other: "/banking/transactions" },
  },
} as const satisfies Record<string, { pages: Record<MoneyKind, string>; [key: string]: unknown }>;
export type MoneyListName = keyof typeof MONEY_LISTS;

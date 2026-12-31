/** Receipts, payments and refunds, named as their PDF is: their pages inside the business, and what deleting one does to the documents it settles or pays back (their numbers follow). */
export const MONEY_DOCUMENTS = {
  "sales-receipt": { basePath: "/sales/receipts", deleteEffect: "These invoices open again" },
  "supplier-payment": { basePath: "/purchases/payments", deleteEffect: "These purchase invoices open again" },
  "customer-refund": { basePath: "/sales/refunds", deleteEffect: "The money is unused again on" },
  "supplier-refund": { basePath: "/purchases/refunds", deleteEffect: "The money is unused again on" },
} as const;
export type MoneyDocumentKind = keyof typeof MONEY_DOCUMENTS;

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
    /** Money of neither a customer, a supplier nor an employee. */
    other: "Other income",
    partyHeader: "From",
    accountHeader: "Paid into",
    ids: { number: "receipt_number", party: "customer_name" },
    storageKey: "sales-receipts",
    /** The pages of each kind's documents. */
    pages: { customer: "/sales/receipts", supplier: MONEY_DOCUMENTS["supplier-refund"].basePath, other: "/banking/transactions" },
  },
  payments: {
    basePath: "/purchases/payments",
    noun: "payment",
    nounPlural: "payments",
    numberHeader: "Payment",
    other: "Expense",
    partyHeader: "To",
    accountHeader: "Paid from",
    ids: { number: "payment_number", party: "supplier_name" },
    storageKey: "purchase-payments",
    pages: { customer: MONEY_DOCUMENTS["customer-refund"].basePath, supplier: "/purchases/payments", other: "/banking/transactions" },
  },
} as const satisfies Record<string, { pages: Record<MoneyKind, string>; [key: string]: unknown }>;
export type MoneyListName = keyof typeof MONEY_LISTS;

/** What a kind is called on a list and its form: other money has its own word on each. */
export const moneyKindLabel = (list: MoneyListName, kind: { value: string; label: string }) => (kind.value === "other" ? MONEY_LISTS[list].other : kind.label);

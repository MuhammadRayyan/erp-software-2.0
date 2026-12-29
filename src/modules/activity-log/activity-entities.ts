import type { SelectOption } from "@/components/ui/select";

/**
 * What the activity log can hold entries about: the name of one, the name in
 * the "Type" filter (with its group) and the page it opens. An entry type
 * that is not listed still shows, named from its own key.
 */
type ActivityEntity = {
  label: string;
  /** Name in the filter, in the plural; without one, the label. */
  filter?: string;
  group?: "Sales" | "Purchases" | "Inventory & projects" | "Accounting & operations";
  /** Page inside the business, from the entry's id. */
  path?: (id: string) => string;
};

const SALES = "Sales";
const PURCHASES = "Purchases";
const INVENTORY = "Inventory & projects";
const OPERATIONS = "Accounting & operations";

const ACTIVITY_ENTITIES: Record<string, ActivityEntity> = {
  sales_invoice: { label: "Sales invoice", filter: "Sales invoices", group: SALES, path: (id) => `sales/invoices/${id}` },
  sales_quote: { label: "Sales quote", filter: "Sales quotes", group: SALES, path: (id) => `sales/quotes/${id}` },
  sales_order: { label: "Sales order", filter: "Sales orders", group: SALES, path: (id) => `sales/orders/${id}` },
  sales_proforma: { label: "Pro forma invoice", filter: "Pro forma invoices", group: SALES, path: (id) => `sales/proformas/${id}` },
  sales_credit_note: { label: "Credit note", filter: "Credit notes", group: SALES, path: (id) => `sales/credit-notes/${id}` },
  delivery_note: { label: "Delivery note", filter: "Delivery notes", group: SALES, path: (id) => `sales/delivery-notes/${id}` },
  receipt: { label: "Receipt", filter: "Receipts", group: SALES, path: (id) => `sales/receipts/${id}` },
  customer_refund: { label: "Customer refund", filter: "Customer refunds", group: SALES, path: (id) => `sales/refunds/${id}` },
  customer: { label: "Customer", filter: "Customers", group: SALES, path: (id) => `customers/${id}` },
  purchase_invoice: { label: "Purchase invoice", filter: "Purchase invoices", group: PURCHASES, path: (id) => `purchases/invoices/${id}` },
  purchase_quote: { label: "Purchase quote", filter: "Purchase quotes", group: PURCHASES, path: (id) => `purchases/quotes/${id}` },
  purchase_order: { label: "Purchase order", filter: "Purchase orders", group: PURCHASES, path: (id) => `purchases/orders/${id}` },
  purchase_proforma: { label: "Supplier pro forma", filter: "Supplier pro formas", group: PURCHASES, path: (id) => `purchases/proformas/${id}` },
  goods_receipt: { label: "Goods receipt", filter: "Goods receipts", group: PURCHASES, path: (id) => `purchases/goods-receipts/${id}` },
  debit_note: { label: "Debit note", filter: "Debit notes", group: PURCHASES, path: (id) => `purchases/debit-notes/${id}` },
  supplier_payment: { label: "Payment", filter: "Payments", group: PURCHASES, path: (id) => `purchases/payments/${id}` },
  supplier_refund: { label: "Supplier refund", filter: "Supplier refunds", group: PURCHASES, path: (id) => `purchases/refunds/${id}` },
  supplier: { label: "Supplier", filter: "Suppliers", group: PURCHASES, path: (id) => `suppliers/${id}` },
  inventory_item: { label: "Inventory item", filter: "Inventory items", group: INVENTORY, path: (id) => `inventory/items/${id}` },
  inventory_location: { label: "Inventory location", filter: "Inventory locations", group: INVENTORY, path: (id) => `inventory/locations/${id}` },
  stock_adjustment: { label: "Stock adjustment", filter: "Stock adjustments", group: INVENTORY, path: (id) => `inventory/adjustments/${id}` },
  stock_transfer: { label: "Stock transfer", filter: "Stock transfers", group: INVENTORY },
  project: { label: "Project", filter: "Projects", group: INVENTORY, path: (id) => `projects/${id}` },
  bank_transaction: { label: "Bank transaction", filter: "Bank transactions", group: OPERATIONS, path: (id) => `banking/transactions/${id}` },
  bank_transfer: { label: "Bank transfer", filter: "Bank transfers", group: OPERATIONS, path: (id) => `banking/transfers/${id}` },
  bank_account: { label: "Bank or cash account", filter: "Bank and cash accounts", group: OPERATIONS, path: (id) => `banking/accounts/${id}` },
  // Both are kept under the bank account they belong to.
  bank_statement: { label: "Bank statement", filter: "Bank statements", group: OPERATIONS, path: (id) => `banking/accounts/${id}` },
  bank_reconciliation: { label: "Bank reconciliation", filter: "Bank reconciliations", group: OPERATIONS, path: (id) => `banking/accounts/${id}?section=reconciliation` },
  bank_rule: { label: "Bank rule", filter: "Bank rules", group: OPERATIONS, path: () => "settings/bank-rules" },
  post_dated_cheque: { label: "Post-dated cheque", filter: "Post-dated cheques", group: OPERATIONS, path: () => "banking/pdcs" },
  payslip: { label: "Payslip", filter: "Payslips", group: OPERATIONS, path: (id) => `payroll/payslips/${id}` },
  payslip_item: { label: "Payslip item", filter: "Payslip items", group: OPERATIONS, path: () => "payroll/items" },
  salary_payment: { label: "Salary payment", filter: "Salary payments", group: OPERATIONS, path: (id) => `payroll/payments/${id}` },
  employee_advance: { label: "Employee advance", filter: "Employee advances", group: OPERATIONS, path: (id) => `payroll/advances/${id}` },
  employee: { label: "Employee", filter: "Employees", group: OPERATIONS, path: (id) => `payroll/employees/${id}` },
  department: { label: "Department", filter: "Departments", group: OPERATIONS, path: () => "payroll/departments" },
  gratuity_accrual: { label: "Gratuity set aside", filter: "Gratuity set aside", group: OPERATIONS, path: () => "payroll/end-of-service?tab=set-aside" },
  manual_journal: { label: "Journal entry", filter: "Journal entries", group: OPERATIONS, path: (id) => `accounting/journal/${id}` },
  recode: { label: "Find and recode", filter: "Find and recode", group: OPERATIONS, path: () => "accounting/find-and-recode" },
  account: { label: "Chart of accounts", filter: "Chart of accounts", group: OPERATIONS, path: () => "accounting/chart-of-accounts" },
  account_group: { label: "Chart of accounts group", filter: "Chart of accounts groups", group: OPERATIONS, path: () => "accounting/chart-of-accounts" },
  vat_period: { label: "VAT period", filter: "VAT periods", group: OPERATIONS, path: (id) => `tax/vat/periods/${id}` },
  fx_revaluation: { label: "FX revaluation", filter: "FX revaluations", group: OPERATIONS, path: () => "accounting/fx-revaluation" },
  bill_scan: { label: "Bill reading", filter: "Bill readings", group: OPERATIONS },
  email: { label: "Email", filter: "Emails", group: OPERATIONS, path: () => "settings/email?tab=sent-emails" },
  email_dispatch: { label: "Email dispatch", filter: "Email dispatches", group: OPERATIONS, path: () => "settings/email?tab=sent-emails" },
  email_settings: { label: "Email settings", filter: "Email settings", group: OPERATIONS, path: () => "settings/email" },
  email_template: { label: "Email template", filter: "Email templates", group: OPERATIONS, path: () => "settings/email?tab=templates" },
  financial_lock: { label: "Financial lock", filter: "Financial lock", group: OPERATIONS, path: () => "settings/opening-balances?tab=lock-date" },
  opening_balances: { label: "Opening balances", filter: "Opening balances", group: OPERATIONS, path: () => "settings/opening-balances" },
  numbering: { label: "Document numbering", filter: "Document numbering", group: OPERATIONS, path: () => "settings/form-defaults?tab=numbering" },
  payment_term: { label: "Payment term", filter: "Payment terms", group: OPERATIONS, path: () => "settings/form-defaults?tab=payment-terms" },
  unit_of_measure: { label: "Unit of measure", filter: "Units of measure", group: OPERATIONS, path: () => "settings/form-defaults?tab=units" },
  currency: { label: "Currency", filter: "Currencies", group: OPERATIONS, path: () => "settings/currencies" },
  user_access: { label: "User access", filter: "User access", group: OPERATIONS, path: () => "settings/users" },
  business_profile: { label: "Business profile", filter: "Business profile", group: OPERATIONS, path: () => "settings/business-profile" },
  tax_settings: { label: "Tax settings", filter: "Tax settings", group: OPERATIONS, path: () => "settings/tax" },
  tax_code: { label: "Tax code", filter: "Tax codes", group: OPERATIONS, path: () => "settings/tax?tab=codes" },
  einvoice_settings: { label: "E-invoicing settings", group: OPERATIONS, path: () => "settings/einvoicing" },
  einvoicing: { label: "E-invoicing", group: OPERATIONS, path: () => "settings/einvoicing" },
  settings: { label: "Settings", group: OPERATIONS, path: () => "settings" },
  business: { label: "Business", group: OPERATIONS },
  custom_field: { label: "Custom field", filter: "Custom fields", group: OPERATIONS, path: () => "settings/custom-fields" },
  activity_log_retention: { label: "Retention policy", filter: "Retention policy", group: OPERATIONS, path: () => "settings/activity-log" },
  platform_admin_access: { label: "Platform admin", filter: "Platform admin", group: OPERATIONS },
};

const wordsOf = (key: string) => key.split("_").map((word, index) => (index === 0 && word ? word[0].toUpperCase() + word.slice(1) : word)).join(" ");

export const activityEntityLabel = (entityType: string): string => ACTIVITY_ENTITIES[entityType]?.label ?? wordsOf(entityType);

type Tone = "neutral" | "info" | "warning" | "success" | "danger";

/** What can be done to a record, as the log's badge says it. An action that is not listed is named from its own key. */
const ACTIVITY_ACTIONS: Record<string, { label: string; tone: Tone }> = {
  created: { label: "Created", tone: "info" },
  updated: { label: "Updated", tone: "neutral" },
  posted: { label: "Posted", tone: "success" },
  reconciled: { label: "Reconciled", tone: "success" },
  emailed: { label: "Emailed", tone: "info" },
  imported: { label: "Imported", tone: "info" },
  restored: { label: "Restored", tone: "info" },
  voided: { label: "Voided", tone: "danger" },
  cancelled: { label: "Cancelled", tone: "danger" },
  reissued: { label: "Corrected", tone: "info" },
  deleted: { label: "Deleted", tone: "danger" },
  settings_changed: { label: "Settings changed", tone: "neutral" },
  viewed: { label: "Viewed", tone: "neutral" },
};

export const activityAction = (action: string) => ACTIVITY_ACTIONS[action] ?? { label: wordsOf(action), tone: "neutral" as Tone };

/** The filters' choices for the types and actions a log holds, in the order of the lists above. */
export function activityFilterOptions(found: { types: string[]; actions: string[] }): { types: SelectOption[]; actions: SelectOption[] } {
  const inOrder = (values: string[], known: string[]) => [...known.filter((key) => values.includes(key)), ...values.filter((key) => !known.includes(key)).sort()];
  return {
    types: inOrder(found.types, Object.keys(ACTIVITY_ENTITIES)).map((value) => {
      const entity = ACTIVITY_ENTITIES[value];
      return { value, label: entity?.filter ?? activityEntityLabel(value), group: entity?.group ?? OPERATIONS };
    }),
    actions: inOrder(found.actions, Object.keys(ACTIVITY_ACTIONS)).map((value) => ({ value, label: activityAction(value).label })),
  };
}

/** The page an entry opens: the history of a posted document that was deleted; null for one without a page. */
export function activityEntityHref(businessId: string, entry: { entityType: string; entityId: string | null; action: string; hasHistory?: boolean }): string | null {
  if (entry.entityId && entry.hasHistory) return `/b/${businessId}/history/${entry.entityType}/${entry.entityId}`;
  if (!entry.entityId || entry.action === "deleted") return null;
  const path = ACTIVITY_ENTITIES[entry.entityType]?.path?.(entry.entityId);
  return path ? `/b/${businessId}/${path}` : null;
}

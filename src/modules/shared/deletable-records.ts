/** The records that can be deleted while nothing uses them (delete-unused-service.ts). */
export const DELETABLE_RECORDS = {
  customer: { module: "sales", section: "customers", noun: { one: "customer", many: "customers" } },
  supplier: { module: "purchases", section: "suppliers", noun: { one: "supplier", many: "suppliers" } },
  inventory_item: { module: "inventory", section: "inventory/items", noun: { one: "item", many: "items" } },
  employee: { module: "payroll", section: "payroll/employees", noun: { one: "employee", many: "employees" } },
  bank_account: { module: "banking", section: "banking/accounts", noun: { one: "account", many: "accounts" } },
} as const;

export type DeletableKind = keyof typeof DELETABLE_RECORDS;

import { hasActionPermission } from "@/core/permissions/permissions";

/**
 * What one person earns is for people with the right to HR & payroll. Whoever
 * reads the ledger, a bank account or a report without it gets the entries of
 * payslips, salary payments and advances as one sum for each day: the same
 * debits, credits and balances, without a document, a name or a link.
 */
export const PAYROLL_DAY = "payroll";
export const PAYROLL_DAY_WORDS = "Payroll";

const DOCUMENTS = ["payslip", "salary_payment", "employee_advance"];

/** Also their voids, repayments and earlier versions, and the day's sum itself. */
export const isPayrollSource = (sourceType: string) => sourceType === PAYROLL_DAY || DOCUMENTS.some((type) => sourceType.startsWith(type));
export const payrollSourceSql = (column: string) => `(${DOCUMENTS.map((type) => `${column} GLOB '${type}*'`).join(" OR ")})`;

export const maySeePay = (businessId: string, userId: string) => hasActionPermission(businessId, userId, "payroll", "view");

/** Puts the payroll rows with the same `key` (their day, and what else tells rows apart) together, where the last of them stands. */
export function onePayrollRow<Row>(rows: readonly Row[], of: (row: Row) => { sourceType: string; key: string }, together: (rows: Row[]) => Row): Row[] {
  const groups = Map.groupBy(rows.filter((row) => isPayrollSource(of(row).sourceType)), (row) => of(row).key);
  if (!groups.size) return [...rows];
  return rows.flatMap((row) => {
    const { sourceType, key } = of(row);
    if (!isPayrollSource(sourceType)) return [row];
    const own = groups.get(key)!;
    return own.at(-1) === row ? [together(own)] : [];
  });
}

/** Whether somebody works here (browser-safe). The leaving date decides, also for somebody switched off: from the day after it they have left. */
export type EmployeeStatus = "active" | "left" | "inactive";

/** `inactive`: switched off without a leaving date, by an import or before one was asked for. */
export const EMPLOYEE_STATUS: Record<EmployeeStatus, { label: string; tone: "success" | "neutral" }> = {
  active: { label: "Active", tone: "success" },
  left: { label: "Left", tone: "neutral" },
  inactive: { label: "Inactive", tone: "neutral" },
};

type Employee = { isActive: boolean; leavingDate: string | null };
export const employeeStatus = ({ isActive, leavingDate }: Employee, today: string): EmployeeStatus => (leavingDate && leavingDate < today ? "left" : isActive || leavingDate ? "active" : "inactive");

/** The same in SQL, for the employee `alias`, with the day bound as @today. */
export const employeeStatusSql = (alias: string) => `CASE WHEN ${alias}.leaving_date < @today THEN 'left' WHEN ${alias}.is_active = 1 OR ${alias}.leaving_date IS NOT NULL THEN 'active' ELSE 'inactive' END`;

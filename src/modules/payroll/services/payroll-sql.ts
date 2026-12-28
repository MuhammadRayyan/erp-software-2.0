/** SQL shared by the payroll lists and services, so every screen counts money the same way. */

/** What has been paid of the payslip `alias`: by posted salary payments, and before those existed here. */
export const payslipPaidSql = (alias: string) => `(${alias}.settled_minor + COALESCE((
  SELECT SUM(paid_line.amount_minor) FROM salary_payment_lines paid_line
  INNER JOIN salary_payments paid ON paid.id = paid_line.payment_id AND paid.document_status = 'posted'
  WHERE paid_line.payslip_id = ${alias}.id), 0))`;

/** What posted payslips have taken back of the advance `alias`. */
export const advanceDeductedSql = (alias: string) => `COALESCE((
  SELECT SUM(taken_line.amount_minor) FROM payslip_lines taken_line
  INNER JOIN payslips taken ON taken.id = taken_line.payslip_id AND taken.document_status = 'posted'
  WHERE taken_line.advance_id = ${alias}.id), 0)`;

/** What the employee paid back of the advance `alias` in money. */
export const advanceRepaidSql = (alias: string) => `COALESCE((
  SELECT SUM(repaid.amount_minor) FROM employee_advance_repayments repaid
  WHERE repaid.advance_id = ${alias}.id AND repaid.document_status = 'posted'), 0)`;

export const advanceRecoveredSql = (alias: string) => `(${advanceDeductedSql(alias)} + ${advanceRepaidSql(alias)})`;

/** The salary of each employee valid in the month bound as @period: the latest that has started. */
const SALARY_NOW_CTE = `salary_now AS (
  SELECT s.employee_id, s.id FROM employee_salaries s
  WHERE s.from_period = (SELECT MAX(x.from_period) FROM employee_salaries x WHERE x.employee_id = s.employee_id
    AND x.from_period <= MIN(@period, COALESCE((SELECT substr(e.leaving_date, 1, 7) FROM employees e WHERE e.id = s.employee_id), @period)))
)`;

/** Per employee: the salary valid in @period, salary not paid yet, and advances not recovered yet. */
export const EMPLOYEE_MONEY_CTE = `
  ${SALARY_NOW_CTE},
  monthly AS (
    SELECT salary_now.employee_id, SUM(CASE WHEN item.type = 'earnings' THEN pay.amount_minor ELSE 0 END) AS amount, SUM(CASE WHEN item.kind = 'basic' THEN pay.amount_minor ELSE 0 END) AS basic
    FROM salary_now INNER JOIN employee_salary_items pay ON pay.salary_id = salary_now.id INNER JOIN payslip_items item ON item.id = pay.item_id GROUP BY salary_now.employee_id
  ),
  due AS (
    SELECT employee_id, SUM(amount) AS amount FROM (
      SELECT p.employee_id, p.net_amount_minor - p.settled_minor AS amount FROM payslips p WHERE p.document_status = 'posted'
      UNION ALL
      SELECT p.employee_id, -l.amount_minor FROM salary_payment_lines l
      INNER JOIN salary_payments sp ON sp.id = l.payment_id AND sp.document_status = 'posted'
      INNER JOIN payslips p ON p.id = l.payslip_id AND p.document_status = 'posted'
    ) GROUP BY employee_id
  ),
  advanced AS (
    SELECT employee_id, SUM(amount) AS amount FROM (
      SELECT a.employee_id, a.amount_minor AS amount FROM employee_advances a WHERE a.document_status = 'posted'
      UNION ALL
      SELECT a.employee_id, -l.amount_minor FROM payslip_lines l
      INNER JOIN payslips p ON p.id = l.payslip_id AND p.document_status = 'posted'
      INNER JOIN employee_advances a ON a.id = l.advance_id AND a.document_status = 'posted'
      UNION ALL
      SELECT a.employee_id, -r.amount_minor FROM employee_advance_repayments r
      INNER JOIN employee_advances a ON a.id = r.advance_id AND a.document_status = 'posted'
      WHERE r.document_status = 'posted'
    ) GROUP BY employee_id
  )`;

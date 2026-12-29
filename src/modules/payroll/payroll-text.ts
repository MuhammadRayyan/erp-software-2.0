import { countLabel, formatDate } from "@/core/format";
import { periodLabel } from "./payroll-periods";

/** Payroll's own words, each written once (browser-safe). */

/**
 * What an entry of payroll says in the ledger. More people read it than may
 * see salaries: a document's number and a payslip item, never who, and never
 * what was typed.
 */
export const ledgerText = {
  payslip: (number: string, period: string) => `Payslip ${number}, ${periodLabel(period)}`,
  payslipLine: (item: string, number: string) => `${item}, ${number}`,
  salariesToPay: (number: string) => `Salaries to pay, ${number}`,
  salaryPayment: (number: string) => `Salary payment ${number}`,
  salaryPaid: (payslipNumber: string) => `Salary paid, ${payslipNumber}`,
  advance: (number: string) => `Employee advance ${number}`,
  repayment: (number: string) => `Employee advance ${number} paid back`,
  gratuitySetAside: (period: string) => `Gratuity set aside for ${periodLabel(period)}`,
  gratuityReleased: (period: string) => `Gratuity set aside too much, ${periodLabel(period)}`,
  /** Gratuity on a payslip: the part set aside before, and the rest. */
  fromSetAside: "from what was set aside",
  aboveSetAside: "above what was set aside",
  voided: (text: string) => `${text}, voided`,
  undone: (text: string) => `${text}, undone`,
};

/** After "the period is closed": the way out for a payslip. */
export const NEXT_PAYSLIP = "Put the difference on the next payslip.";

/** Beside the overtime of a month. Labour Law, Article 19(2): the normal hour on the basic salary, and a quarter more. */
export const OVERTIME_HELP = "Basic salary / 30 / 8 x 1.25 for each hour";

/** The lines of a final payslip, so that both sides read what the amounts are made of. */
export const gratuityText = (joiningDate: string, lastDay: string) => `Gratuity, ${formatDate(joiningDate)} to ${formatDate(lastDay)}`;
export const unusedLeaveText = (days?: number) => (days ? `Unused leave, ${countLabel(days, "day")}` : "Unused leave");

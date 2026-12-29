import { calculateUaeEosb } from "./services/eosb-calculator";
import type { Settlement } from "./services/end-of-service-service";
import type { GratuityPaid } from "./services/gratuity-accrual-service";

type Known = { joiningDate: string; basicSalaryMinor: number; gratuityEligible: boolean; gratuityPaid: GratuityPaid };

/** The gratuity and unused leave due on a last working day, and how the gratuity comes about (browser-safe). */
export function settlementAmounts(settlement: Known, input: { lastDay: string; unpaidDays: number; unusedDays: number }) {
  const { joiningDate, basicSalaryMinor, gratuityEligible, gratuityPaid } = settlement;
  const result = calculateUaeEosb({ joiningDate, terminationDate: input.lastDay, basicSalaryMinor, unpaidLeaveDays: input.unpaidDays, unusedLeaveDays: input.unusedDays });
  const paidMinor = Math.min(gratuityPaid.amount, result.gratuityMinor);
  const gratuityMinor = gratuityEligible && !gratuityPaid.settled ? result.gratuityMinor - paidMinor : 0;
  return { result, paidMinor, gratuityMinor, leaveMinor: result.leaveEncashmentMinor };
}

/** Whether there is something to make a final payslip of: pay that is left, not less than what goes off it, and all of it, the month's salary not on a draft. */
export const canMakeFinalPayslip = ({ pay }: Pick<Settlement, "pay">) => pay !== null && !pay.salaryDraft && pay.netMinor >= 0 && pay.lines.some((line) => line.type === "earnings");

/** Days as they stand in an address: undefined unless a number was typed. */
export const settlementDays = (value: string | undefined) => (value && /^\d{1,4}(\.\d{1,2})?$/.test(value) ? Number(value) : undefined);

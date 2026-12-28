import { addMinor } from "@/modules/accounting/calculations/money";
import { calculateUaeEosb } from "./services/eosb-calculator";
import type { Settlement } from "./services/end-of-service-service";

/** What a settlement pays for a last working day (browser-safe: the page and the final payslip work it out alike). */
export function settlementAmounts(settlement: Settlement & { joiningDate: string }, input: { lastDay: string; unpaidDays: number; unusedDays: number }) {
  const { joiningDate, basicSalaryMinor, gratuityEligible, gratuityPaid, advancesMinor } = settlement;
  const result = calculateUaeEosb({ joiningDate, terminationDate: input.lastDay, basicSalaryMinor, unpaidLeaveDays: input.unpaidDays, unusedLeaveDays: input.unusedDays });
  const paidMinor = Math.min(gratuityPaid.amount, result.gratuityMinor);
  const gratuityMinor = gratuityEligible && !gratuityPaid.settled ? result.gratuityMinor - paidMinor : 0;
  return { result, paidMinor, gratuityMinor, leaveMinor: result.leaveEncashmentMinor, totalMinor: addMinor([gratuityMinor, result.leaveEncashmentMinor, -advancesMinor]) };
}

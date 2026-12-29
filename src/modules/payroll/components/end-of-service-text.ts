import { addDaysIso } from "@/core/dates";
import { countLabel } from "@/core/format";
import { calculateUaeEosb } from "../services/eosb-calculator";
import type { EndOfServiceStatus } from "../services/end-of-service-service";
import type { GratuityAccrualPreview } from "../services/gratuity-accrual-service";

export const END_OF_SERVICE_STATUS: Record<EndOfServiceStatus, { label: string; tone: "neutral" | "warning" | "success" }> = {
  starting: { label: "Not started yet", tone: "neutral" },
  working: { label: "Working", tone: "neutral" },
  left: { label: "Left, to settle", tone: "warning" },
  settled: { label: "Settled", tone: "success" },
};

/** "5 years 11 months", the last day included; days only in the first month. */
export function serviceText(joiningDate: string, lastDay: string) {
  const { years, months, days } = calculateUaeEosb({ joiningDate, terminationDate: addDaysIso(lastDay, 1), basicSalaryMinor: 0 }).durationSummary;
  return [years && countLabel(years, "year"), months && countLabel(months, "month")].filter(Boolean).join(" ") || countLabel(days, "day");
}

/** What was set aside before the books were kept here counts towards the first month. */
export const heldBeforeText = ({ amountMinor, isOpening }: NonNullable<GratuityAccrualPreview["heldBefore"]>, money: (minor: number) => string) =>
  `${money(amountMinor)} ${isOpening ? "from your opening balances" : "already on the account"} is counted.`;

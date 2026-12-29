import { countLabel } from "@/core/format";
import type { BankRuleRun } from "./bank-rule-service";

/** "5 recorded, 1 left alone, 2 refused", and under it why. */
export function ruleRunMessage({ appliedCount, leftAlone, refused }: Omit<BankRuleRun, "matchedLines">) {
  const numbers = [...new Set(leftAlone.map((line) => line.entryNumber))];
  const shown = numbers.length > 3 ? `${numbers.slice(0, 3).join(", ")} and ${numbers.length - 3} more` : numbers.join(", ");
  const refusedCount = refused.reduce((sum, entry) => sum + entry.count, 0);
  return {
    complete: !leftAlone.length && !refusedCount,
    title: [
      `${countLabel(appliedCount, "line")} recorded`,
      ...(leftAlone.length ? [`${leftAlone.length} left alone`] : []),
      ...(refusedCount ? [`${refusedCount} refused`] : []),
    ].join(", "),
    reasons: [
      ...(leftAlone.length ? [leftAlone.length === 1 ? `It is probably ${shown}.` : `They are probably in the books already: ${shown}.`] : []),
      ...refused.map(({ reason, count, ruleNames }) => `${count} by ${ruleNames.length > 3 ? `${ruleNames.length} rules` : ruleNames.join(", ")}: ${reason}`),
    ],
  };
}

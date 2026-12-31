import { computeDocumentTotals } from "@/components/documents/document-calculations";
import { normalizeDocumentDiscount } from "@/modules/accounting/calculations/document-pricing";
import { amountOff, goodsBack } from "@/modules/accounting/calculations/note-part";
import type { RefundOrCancelPlan } from "@/modules/documents/engine/refund-or-cancel";

/** The note for goods or a lower price as the lines stand now; the server works it out the same way (refund-or-cancel.ts). */
export function previewPart(plan: RefundOrCancelPlan, answer: "goods" | "price", quantities: readonly string[], amounts: readonly string[]) {
  const { start, taxCodes, calculationVersion, openMinor, neverPaidMinor } = plan.part!;
  const { minorUnit } = plan.money;
  try {
    const part = answer === "goods" && start.inPieces ? goodsBack(start, quantities, minorUnit) : amountOff(start, amounts, minorUnit, "", { taxCodes, calculationVersion });
    const totals = computeDocumentTotals(part.lines, taxCodes, minorUnit, part.amountsIncludeTax, calculationVersion, normalizeDocumentDiscount(part.documentDiscountType, part.documentDiscountValue), start.known);
    // A note first takes what is still open; what was closed without money is nobody's credit.
    const beyondMinor = Math.max(0, totals.totalMinor - openMinor);
    return { noteMinor: totals.totalMinor, freedMinor: beyondMinor - Math.min(beyondMinor, neverPaidMinor), error: null };
  } catch (error) {
    return { noteMinor: 0, freedMinor: 0, error: error instanceof Error ? error.message : "Check the amounts." };
  }
}

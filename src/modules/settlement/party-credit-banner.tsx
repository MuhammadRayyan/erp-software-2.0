"use client";

import { ApplyAdvanceCreditDialog } from "@/components/documents/apply-advance-credit-dialog";
import { applyPartyCreditAction } from "./party-credit-actions";

export type PartyCreditItem = {
  kind: "payment" | "note";
  sourceId: string;
  number: string;
  date: string;
  currencyCode: string;
  unallocatedMinor: number;
};

/**
 * Offers a party's unallocated credit (from receipts/payments and from
 * credit/debit notes) on an open invoice or bill.
 */
export function PartyCreditBanner({
  businessId,
  side,
  documentId,
  documentNumber,
  balanceMinor,
  currencyCode,
  minorUnit,
  credits,
}: {
  businessId: string;
  side: "customer" | "supplier";
  documentId: string;
  documentNumber: string;
  balanceMinor: number;
  currencyCode: string;
  minorUnit: number;
  credits: PartyCreditItem[];
}) {
  const customer = side === "customer";
  return (
    <ApplyAdvanceCreditDialog
      balanceMinor={balanceMinor}
      currencyCode={currencyCode}
      minorUnit={minorUnit}
      items={credits.map((credit) => ({
        id: `${credit.kind}:${credit.sourceId}`,
        number: credit.number,
        date: credit.date,
        currencyCode: credit.currencyCode,
        unallocatedAmountMinor: credit.unallocatedMinor,
      }))}
      labels={{
        bannerTitle: customer ? "Customer credit available" : "Supplier credit available",
        bannerDescription: (formattedPool) => (
          <><strong className="font-semibold text-foreground">{formattedPool}</strong> unallocated</>
        ),
        triggerLabel: "Apply credit",
        dialogTitle: `Apply credit to ${documentNumber}`,
        dialogDescription: customer ? "Settle this invoice from the customer's credit." : "Settle this bill from the supplier's credit.",
        selectLabel: "Credit",
        missingSelectionError: "Choose the credit to apply.",
        openBalanceLabel: customer ? "Invoice balance:" : "Bill balance:",
        exceedOpenBalanceLabel: customer ? "invoice balance" : "bill balance",
        unallocatedCreditLabel: "Available:",
        exceedAvailableCreditLabel: "available credit",
        submitLabel: "Apply credit",
      }}
      onApply={(selectedId, amount) => {
        const [kind, sourceId] = selectedId.split(":") as ["payment" | "note", string];
        return applyPartyCreditAction(businessId, side, { sourceKind: kind, sourceId, documentId, amount });
      }}
    />
  );
}

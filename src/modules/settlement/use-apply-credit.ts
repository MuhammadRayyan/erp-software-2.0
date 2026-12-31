"use client";

import { useRouter } from "next/navigation";
import { formatMoney } from "@/core/format";
import { saveAnswer } from "@/lib/action-result";
import { andList } from "@/lib/and-list";
import { toast } from "@/lib/toast";
import { applyAllCreditAction, undoAppliedCreditAction } from "./party-credit-actions";

/** Puts unused money on an invoice and says so, with Undo. Answers why it could not. */
export function useApplyCredit(businessId: string, side: "customer" | "supplier") {
  const router = useRouter();
  return async (documentId: string, options: Parameters<typeof applyAllCreditAction>[3] = {}): Promise<string | null> => {
    const { error, applied } = await saveAnswer(applyAllCreditAction(businessId, side, documentId, options));
    if (error || !applied) return error ?? "The money could not be used.";
    const undo = async () => {
      const result = await saveAnswer(undoAppliedCreditAction(businessId, side, documentId, applied.used.map(({ kind, allocationId, amountMinor }) => ({ kind, allocationId, amountMinor }))));
      if (result.error) toast.error(result.error);
      else toast.success(`Taken off ${applied.documentNumber} again`);
      router.refresh();
    };
    toast.success(`${formatMoney(applied.totalMinor, applied.currencyCode)} of ${andList(applied.used.map((row) => row.number))} used on ${applied.documentNumber}`, { action: { label: "Undo", onClick: () => void undo() } });
    router.refresh();
    return null;
  };
}

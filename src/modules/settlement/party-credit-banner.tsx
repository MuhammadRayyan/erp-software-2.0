"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Coins } from "lucide-react";
import { useActionPermission } from "@/components/permissions-provider";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { formatMoney } from "@/core/format";
import { saveAnswer } from "@/lib/action-result";
import { andList } from "@/lib/and-list";
import { toast } from "@/lib/toast";
import { DOCUMENT_WORDS } from "@/modules/documents/document-words";
import { applyAllCreditAction, undoAppliedCreditAction } from "./party-credit-actions";

/**
 * On an open invoice: the unused money of its customer or supplier, which one
 * click puts on it, oldest first. To use one receipt or note, or only a part
 * of it, one starts from that document. Only for people who may do it.
 */
export function PartyCreditBanner({ businessId, side, documentId, documentNumber, partyName, currencyCode, unusedMinor }: {
  businessId: string;
  side: "customer" | "supplier";
  documentId: string;
  documentNumber: string;
  partyName: string;
  currencyCode: string;
  unusedMinor: number;
}) {
  const router = useRouter();
  const canPost = useActionPermission("post", side === "customer" ? "sales" : "purchases");
  const [pending, startTransition] = useTransition();
  if (!canPost) return null;

  const apply = () => startTransition(async () => {
    const { error, applied } = await saveAnswer(applyAllCreditAction(businessId, side, documentId));
    if (error || !applied) return void toast.error(error ?? "The money could not be used.");
    const undo = async () => {
      const result = await saveAnswer(undoAppliedCreditAction(businessId, side, documentId, applied.used.map(({ kind, allocationId, amountMinor }) => ({ kind, allocationId, amountMinor }))));
      if (result.error) toast.error(result.error);
      else toast.success(`Taken off ${documentNumber} again`);
      router.refresh();
    };
    toast.success(`${formatMoney(applied.totalMinor, applied.currencyCode)} used from ${andList(applied.used.map((row) => row.number))}`, { action: { label: "Undo", onClick: () => void undo() } });
    router.refresh();
  });

  return (
    <Callout tone="success" icon={Coins} className="mb-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p>{partyName} has <strong className="money font-semibold">{formatMoney(unusedMinor, currencyCode)}</strong> {DOCUMENT_WORDS.unused.toLowerCase()}</p>
        <Button size="sm" variant="secondary" loading={pending} onClick={apply}>{DOCUMENT_WORDS.useHere}</Button>
      </div>
    </Callout>
  );
}

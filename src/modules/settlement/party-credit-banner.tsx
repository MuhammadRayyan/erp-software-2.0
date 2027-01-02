"use client";

import { useTransition } from "react";
import { Coins } from "lucide-react";
import { useActionPermission } from "@/components/permissions-provider";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { formatMoney } from "@/core/format";
import { toast } from "@/lib/toast";
import { DOCUMENT_WORDS } from "@/modules/documents/document-words";
import { useApplyCredit } from "./use-apply-credit";

/**
 * On an open invoice: the unused money of its customer or supplier, which one
 * click puts on it, oldest first. To use one receipt or note, or only a part
 * of it, one starts from that document. Only for people who may do it.
 */
export function PartyCreditBanner({ businessId, side, documentId, partyName, currencyCode, unusedMinor }: {
  businessId: string;
  side: "customer" | "supplier";
  documentId: string;
  partyName: string;
  currencyCode: string;
  unusedMinor: number;
}) {
  const apply = useApplyCredit(businessId, side);
  const canPost = useActionPermission("post", side === "customer" ? "sales" : "purchases");
  const [pending, startTransition] = useTransition();
  if (!canPost) return null;

  const useIt = () => startTransition(async () => {
    const refusal = await apply(documentId);
    if (refusal) toast.error(refusal);
  });

  return (
    <Callout tone="success" icon={Coins} className="mb-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p>{partyName} has <strong className="money font-semibold">{formatMoney(unusedMinor, currencyCode)}</strong> {DOCUMENT_WORDS.unused.toLowerCase()}</p>
        <Button size="sm" variant="secondary" loading={pending} onClick={useIt}>{DOCUMENT_WORDS.useHere}</Button>
      </div>
    </Callout>
  );
}

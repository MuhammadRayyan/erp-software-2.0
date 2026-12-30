"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useActionPermission } from "@/components/permissions-provider";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { saveAnswer } from "@/lib/action-result";
import { toast } from "@/lib/toast";
import { KEEP_IT } from "@/lib/undo-words";
import { removeCreditAllocationAction } from "./party-credit-actions";

/** "Remove" beside a receipt, payment or note that settles an invoice: on that document's page and on the invoice's. */
export function TakeOffButton({ businessId, side, kind, allocationId, sourceNumber, documentNumber, amount }: {
  businessId: string;
  side: "customer" | "supplier";
  kind: "payment" | "note";
  allocationId: string;
  sourceNumber: string;
  documentNumber: string;
  /** What it settles, as shown. */
  amount: string;
}) {
  const router = useRouter();
  const canPost = useActionPermission("post", side === "customer" ? "sales" : "purchases");
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  if (!canPost) return null;
  return (
    <>
      <Button press type="button" size="sm" variant="ghost" aria-label={`Remove ${sourceNumber} from ${documentNumber}`} onClick={() => { setError(""); setAsking(true); }}>Remove</Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={(open) => { if (!open && !pending) setAsking(false); }}
        title={`Remove ${sourceNumber} from ${documentNumber}?`}
        description={`${documentNumber} opens again by ${amount}, and that is unused on ${sourceNumber}.`}
        confirmLabel="Remove"
        cancelLabel={KEEP_IT}
        tone="danger"
        pending={pending}
        error={error}
        onConfirm={() => startTransition(async () => {
          const result = await saveAnswer(removeCreditAllocationAction(businessId, side, kind, allocationId));
          if (result.error) return setError(result.error);
          setAsking(false);
          toast.success(`${sourceNumber} taken off ${documentNumber}`);
          router.refresh();
        })}
      />
    </>
  );
}

"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMayEditDocument } from "@/components/permissions-provider";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { saveAnswer } from "@/lib/action-result";
import { toast } from "@/lib/toast";
import { takeCustomerDetailsAction } from "@/modules/documents/buyer-details-actions";

/** On a posted invoice or credit note whose customer was corrected since. It never changes by itself: the customer may hold the paper. */
export function CustomerChangedNotice({ businessId, source, documentId }: { businessId: string; source: "sales_invoice" | "sales_credit_note"; documentId: string }) {
  const router = useRouter();
  const mayEdit = useMayEditDocument()("posted");
  const [pending, setPending] = useState(false);
  if (!mayEdit) return null;
  async function take() {
    setPending(true);
    const result = await saveAnswer(takeCustomerDetailsAction(businessId, source, documentId));
    setPending(false);
    if (result.error) return void toast.error(result.error);
    toast.success("Customer's details updated");
    router.refresh();
  }
  return (
    <Callout className="mb-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>The customer&apos;s details have changed.</span>
        <Button size="sm" variant="secondary" loading={pending} onClick={take}>Use the new ones</Button>
      </div>
    </Callout>
  );
}

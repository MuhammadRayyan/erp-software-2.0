"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import Link from "@/components/ui/link";
import { toast } from "@/lib/toast";
import { answerNotVatRegisteredAction } from "./actions";

export function VatQuestionCallout({ businessId, onTaxPage }: { businessId: string; onTaxPage: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  async function no() {
    setPending(true);
    const result = await answerNotVatRegisteredAction(businessId);
    setPending(false);
    if (result.error) return void toast.error(result.error);
    toast.success("Saved: not registered for VAT");
    router.refresh();
  }
  return (
    <Callout tone="warning" className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-2">
      <span className="font-medium">Is your business registered for VAT?</span>
      <span className="flex gap-2">
        {onTaxPage ? null : <Button size="sm" variant="secondary" asChild><Link href={`/b/${businessId}/settings/tax`}>Yes</Link></Button>}
        <Button size="sm" variant="secondary" loading={pending} onClick={no}>{onTaxPage ? "No, not registered" : "No"}</Button>
      </span>
    </Callout>
  );
}

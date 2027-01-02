"use client";

import { CircleCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useBatchRunner } from "@/components/batch/use-batch-runner";
import { batchSetBankAccountsActiveAction } from "./actions";

/** On the page of an inactive account, in place of everything that would put new money on it. */
export function ActivateAccountButton({ businessId, accountId }: { businessId: string; accountId: string }) {
  const { pending, run } = useBatchRunner();
  return (
    <Button
      permission="edit"
      loading={pending}
      onClick={() => run(() => batchSetBankAccountsActiveAction(businessId, [accountId], true), { noun: { one: "account", many: "accounts" }, done: "Activated", verb: "activate" })}
    >
      <CircleCheck className="size-4" /> Activate
    </Button>
  );
}

import { Landmark } from "lucide-react";
import { Callout } from "@/components/ui/callout";
import Link from "@/components/ui/link";
import { hasActionPermission } from "@/core/permissions/permissions";
import { formatDate } from "@/core/format";
import { getBankMatch } from "./matching-service";
import type { MatchSourceType } from "./matching-types";
import { bankLinesText, HELD_BY_BANK } from "./words";

/** Above the form of a receipt, payment, refund …: the bank line it is matched with, and what a change does to it. */
export function BankMatchNote({ businessId, userId, type, id }: { businessId: string; userId: string; type: MatchSourceType; id: string }) {
  const match = getBankMatch(businessId, userId, type, id);
  if (!match) return null;
  const { reconciliation, lines } = match;
  const name = reconciliation && `the reconciliation of ${formatDate(reconciliation.date)}`;
  return (
    <Callout icon={Landmark} className="mb-5">
      {reconciliation ? (
        <>
          {HELD_BY_BANK} can&apos;t be changed. It is in{" "}
          {hasActionPermission(businessId, userId, "banking", "view")
            ? <Link href={`/b/${businessId}/banking/accounts/${reconciliation.accountId}/reconcile?reconciliationId=${reconciliation.id}`} className="font-medium text-primary hover:underline">{name}</Link>
            : name}
          . Undo that first.
        </>
      ) : <>Matched with the {bankLinesText(lines)}. Another account or amount, or a date after the bank&apos;s, opens it again.</>}
    </Callout>
  );
}

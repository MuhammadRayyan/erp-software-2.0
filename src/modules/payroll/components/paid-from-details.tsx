import Link from "@/components/ui/link";
import { formatDate } from "@/core/format";
import type { getSourceBankingStatus } from "@/modules/banking/banking-report-service";
import type { PartyDetail } from "@/modules/shared/party-page";

/** Where a salary payment or an advance left from, once, and the bank statement only when it is on one. */
export function paidFromDetails({ businessId, banking, canOpen }: { businessId: string; banking: ReturnType<typeof getSourceBankingStatus>; canOpen: boolean }): PartyDetail[] {
  if (!banking?.bank_account_id) return [];
  const name = banking.bank_account_name;
  return [
    { label: "Paid from", value: canOpen ? <Link href={`/b/${businessId}/banking/accounts/${banking.bank_account_id}`} className="font-medium text-primary hover:underline">{name}</Link> : name },
    ...(banking.statement_date ? [{ label: "Bank statement", value: `${banking.reconciled ? "Reconciled" : "Matched"} ${formatDate(banking.statement_date)}` }] : []),
  ];
}

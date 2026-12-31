import { DOCUMENT_WORDS } from "@/modules/documents/document-words";
import Link from "@/components/ui/link";
import { formatDate, formatMoney } from "@/core/format";
import type { SourceBankingStatus } from "@/modules/banking/banking-report-service";
import { NOT_ON_STATEMENT } from "@/modules/banking/words";
import { DetailsSection, DetailsTable } from "./document-details";

type SettlementStatus = "draft" | "pending_approval" | "posted" | "void";

/** The invoices (or bills) a receipt or supplier payment settles, or the credits a refund pays back. Nothing without any. */
export function SettlementAllocations({
  title = DOCUMENT_WORDS.usedFor,
  documentLabel,
  currencyCode,
  baseCurrencyCode,
  rows,
}: {
  title?: string;
  /** Heading of the column that names the documents. */
  documentLabel: string;
  currencyCode: string;
  baseCurrencyCode: string;
  rows: { id: string; href: string; number: string; amountMinor: number; baseAmountMinor: number }[];
}) {
  const foreign = currencyCode !== baseCurrencyCode;
  return (
    <DetailsSection title={title} hidden={!rows.length}>
      <DetailsTable className="data-table min-w-table-md">
        <thead>
          <tr>
            <th>{documentLabel}</th>
            <th className="text-right!">Amount</th>
            {foreign && <th className="text-right!">In {baseCurrencyCode}</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td>
                <Link href={row.href} className="tabular font-medium text-primary hover:underline">
                  {row.number}
                </Link>
              </td>
              <td className="money text-right">{formatMoney(row.amountMinor, currencyCode)}</td>
              {foreign && <td className="money text-right">{formatMoney(row.baseAmountMinor, baseCurrencyCode)}</td>}
            </tr>
          ))}
        </tbody>
      </DetailsTable>
    </DetailsSection>
  );
}

/**
 * Where a receipt, supplier payment or refund stands in banking: its account,
 * and whether the bank statement shows it (nothing for one from before the
 * first statement, as in the account's list). Left out when the money is not in a
 * bank account, or for a draft that has not been matched.
 */
export function SettlementBanking({
  businessId,
  status,
  banking,
  canOpenBankAccount,
}: {
  businessId: string;
  status: SettlementStatus;
  banking: SourceBankingStatus | undefined;
  canOpenBankAccount: boolean;
}) {
  if (!banking?.bank_account_id || (status !== "posted" && !banking.statement_line_id)) return null;
  const account = `/b/${businessId}/banking/accounts/${banking.bank_account_id}`;
  const link = (href: string, text: string) => (canOpenBankAccount ? <Link href={href} className="font-medium text-primary hover:underline">{text}</Link> : text);
  return (
    <DetailsSection title="Banking">
      <dl className="grid gap-4 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-muted-foreground">{banking.is_cash_account ? "Cash account" : "Bank account"}</dt>
          <dd className="mt-1">{link(account, banking.bank_account_name ?? "")}</dd>
        </div>
        {!banking.is_cash_account && (banking.statement_date || banking.reconciliation_date || banking.state === "open") && (
          <div>
            <dt className="text-xs text-muted-foreground">Bank statement</dt>
            <dd className="mt-1">
              {banking.reconciliation_id && banking.reconciliation_date ? link(`${account}/reconcile?reconciliationId=${banking.reconciliation_id}`, `Reconciled ${formatDate(banking.reconciliation_date)}`)
                : banking.statement_date ? `Matched ${formatDate(banking.statement_date)}` : NOT_ON_STATEMENT}
            </dd>
          </div>
        )}
      </dl>
    </DetailsSection>
  );
}

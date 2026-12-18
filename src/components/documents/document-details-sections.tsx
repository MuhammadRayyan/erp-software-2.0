import Link from "@/components/ui/link";
import { formatDate, formatMoney } from "@/core/format";
import { DetailsSection, DetailsTable } from "./document-details";

/** One linked document on the Details tab, e.g. `{ label: "Sales invoice", number: "INV-0004", href }`. */
export type DetailsLink = { key: string; label: string; number: string; href: string };

/** A Details card of links to other documents (source documents, journals). Nothing without links. */
export function DetailsLinks({ title, links }: { title: string; links: DetailsLink[] }) {
  return (
    <DetailsSection title={title} hidden={!links.length}>
      <div className="flex flex-wrap gap-3">
        {links.map((link) => (
          <Link key={link.key} href={link.href} className="rounded-md border border-border bg-surface px-3 py-2 text-sm font-medium text-primary hover:underline">
            {link.label}: <span className="tabular">{link.number}</span>
          </Link>
        ))}
      </div>
    </DetailsSection>
  );
}

type SettlementStatus = "draft" | "pending_approval" | "posted" | "void";

const allocationStatus: Record<SettlementStatus, string> = {
  posted: "Active",
  pending_approval: "Pending approval",
  draft: "Draft",
  void: "Released by reversal",
};

/** The invoices (or bills) a receipt or supplier payment settles. Nothing without allocations. */
export function SettlementAllocations({
  businessId,
  side,
  status,
  currencyCode,
  baseCurrencyCode,
  rows,
}: {
  businessId: string;
  side: "sales" | "purchases";
  status: SettlementStatus;
  currencyCode: string;
  baseCurrencyCode: string;
  rows: { id: string; invoiceId: string; invoiceNumber: string; amountMinor: number; baseAmountMinor: number }[];
}) {
  const foreign = currencyCode !== baseCurrencyCode;
  const basePath = side === "purchases" ? "/purchases/invoices" : "/sales/invoices";
  return (
    <DetailsSection title="Allocations" hidden={!rows.length}>
      <DetailsTable className="data-table min-w-table-md">
        <thead>
          <tr>
            <th>{side === "purchases" ? "Purchase invoice" : "Sales invoice"}</th>
            <th className="text-right!">Amount</th>
            {foreign && <th className="text-right!">In {baseCurrencyCode}</th>}
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td>
                <Link href={`/b/${businessId}${basePath}/${row.invoiceId}`} className="tabular font-medium text-primary hover:underline">
                  {row.invoiceNumber}
                </Link>
              </td>
              <td className="money text-right">{formatMoney(row.amountMinor, currencyCode)}</td>
              {foreign && <td className="money text-right">{formatMoney(row.baseAmountMinor, baseCurrencyCode)}</td>}
              <td>{allocationStatus[status]}</td>
            </tr>
          ))}
        </tbody>
      </DetailsTable>
    </DetailsSection>
  );
}

/**
 * Where a receipt or supplier payment stands in banking: its bank account,
 * statement match and reconciliation. Left out when the money is not in a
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
  banking: { bank_account_id: string | null; bank_account_name: string | null; statement_line_id: string | null; statement_date: string | null; reconciled: number } | undefined;
  canOpenBankAccount: boolean;
}) {
  if (!banking?.bank_account_id || (status !== "posted" && !banking.statement_line_id)) return null;
  return (
    <DetailsSection title="Banking">
      <dl className="grid gap-4 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-muted-foreground">Bank account</dt>
          <dd className="mt-1">
            {canOpenBankAccount ? (
              <Link href={`/b/${businessId}/banking/accounts/${banking.bank_account_id}`} className="font-medium text-primary hover:underline">
                {banking.bank_account_name}
              </Link>
            ) : (
              banking.bank_account_name
            )}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Statement match</dt>
          <dd className="mt-1">{banking.statement_line_id ? `Matched${banking.statement_date ? ` ${formatDate(banking.statement_date)}` : ""}` : "Not matched"}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Reconciliation</dt>
          <dd className="mt-1">{banking.reconciled ? "Reconciled" : "Outstanding"}</dd>
        </div>
      </dl>
    </DetailsSection>
  );
}

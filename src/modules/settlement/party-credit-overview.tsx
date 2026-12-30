"use client";

import { DOCUMENT_WORDS } from "@/modules/documents/document-words";
import Link from "@/components/ui/link";
import { useActionPermission } from "@/components/permissions-provider";
import { formatDate, formatMoney } from "@/core/format";
import { ApplyCreditDialog, RefundDialog, useCanRefund, type OpenCreditDocument } from "./party-credit-panel";

type Side = "customer" | "supplier";

export type PartyCreditOverviewSource = {
  kind: "payment" | "note";
  sourceId: string;
  number: string;
  date: string;
  currencyCode: string;
  minorUnit: number;
  totalMinor: number;
  allocatedMinor: number;
  refundedMinor: number;
  refunds: Array<{ id: string; refundNumber: string }>;
  unallocatedMinor: number;
  openDocuments: OpenCreditDocument[];
  bankAccounts: Array<{ id: string; name: string }>;
  startAccountId: string;
};

const paths = {
  customer: { payment: "sales/receipts", note: "sales/credit-notes", refund: "sales/refunds", module: "sales" as const },
  supplier: { payment: "purchases/payments", note: "purchases/debit-notes", refund: "purchases/refunds", module: "purchases" as const },
};

/**
 * A party's unused money and where it comes from: one row per receipt /
 * payment / note that still has some, with its amount, what was used or
 * refunded, and what is left. The rows add up to the party's credit.
 */
export function PartyCreditOverview({
  businessId,
  side,
  baseCurrencyCode,
  today,
  totalBaseMinor,
  sources,
}: {
  businessId: string;
  side: Side;
  baseCurrencyCode: string;
  today: string;
  totalBaseMinor: number;
  sources: PartyCreditOverviewSource[];
}) {
  const text = paths[side];
  const canPost = useActionPermission("post", text.module);
  const canRefund = useCanRefund(text.module);
  if (sources.length === 0) return null;
  return (
    <section aria-label={DOCUMENT_WORDS.unused} className="data-panel mb-5">
      <div className="flex h-12 items-center justify-between border-b border-border px-4">
        <h2 className="font-semibold">{DOCUMENT_WORDS.unused}</h2>
        <span className="money font-semibold">{formatMoney(totalBaseMinor, baseCurrencyCode)}</span>
      </div>
      <div className="overflow-x-auto">
        <table className="data-table min-w-table-lg">
          <thead>
            <tr>
              <th>From</th>
              <th>Date</th>
              <th className="text-right!">Amount</th>
              <th className="text-right!">Used</th>
              <th className="text-right!">Refunded</th>
              <th className="text-right!">{DOCUMENT_WORDS.unused}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {sources.map((source) => {
              const money = (amountMinor: number) => formatMoney(amountMinor, source.currencyCode, source.minorUnit);
              return (
                <tr key={`${source.kind}-${source.sourceId}`}>
                  <td>
                    <Link href={`/b/${businessId}/${text[source.kind]}/${source.sourceId}`} className="tabular font-medium text-primary hover:underline">{source.number}</Link>
                  </td>
                  <td>{formatDate(source.date)}</td>
                  <td className="money text-right">{money(source.totalMinor)}</td>
                  <td className="money text-right">{source.allocatedMinor ? money(source.allocatedMinor) : "—"}</td>
                  <td className="money text-right">
                    {source.refundedMinor ? money(source.refundedMinor) : "—"}
                    {source.refunds.map((refund) => (
                      <Link key={refund.id} href={`/b/${businessId}/${text.refund}/${refund.id}`} className="block text-xs text-primary hover:underline">{refund.refundNumber}</Link>
                    ))}
                  </td>
                  <td className="money text-right font-semibold">{money(source.unallocatedMinor)}</td>
                  <td className="text-right">
                    <div className="flex justify-end gap-2">
                      {canPost && (
                        <ApplyCreditDialog
                          businessId={businessId}
                          side={side}
                          kind={source.kind}
                          sourceId={source.sourceId}
                          sourceNumber={source.number}
                          currencyCode={source.currencyCode}
                          minorUnit={source.minorUnit}
                          unallocatedMinor={source.unallocatedMinor}
                          openDocuments={source.openDocuments}
                        />
                      )}
                      {canRefund && (
                        <RefundDialog
                          businessId={businessId}
                          side={side}
                          kind={source.kind}
                          sourceId={source.sourceId}
                          sourceNumber={source.number}
                          sourceDate={source.date}
                          currencyCode={source.currencyCode}
                          minorUnit={source.minorUnit}
                          unallocatedMinor={source.unallocatedMinor}
                          bankAccounts={source.bankAccounts}
                          startAccountId={source.startAccountId}
                          today={today}
                        />
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

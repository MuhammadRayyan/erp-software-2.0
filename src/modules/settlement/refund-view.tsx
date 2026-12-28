import "server-only";

import { Fragment } from "react";
import { notFound } from "next/navigation";
import { AmendedBadge, PostingHistory } from "@/components/documents/posting-history";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { DocumentApprovalBanner } from "@/components/approvals/document-approval-banner";
import { DocumentDetails } from "@/components/documents/document-details";
import { SettlementAllocations, SettlementBanking } from "@/components/documents/document-details-sections";
import type { FlowStep } from "@/components/documents/document-flow-stepper";
import { NoticeToast } from "@/components/notice-toast";
import { PageHeader } from "@/components/page-header";
import { StatusBadge } from "@/components/status-badge";
import Link from "@/components/ui/link";
import { formatDate, formatMoney } from "@/core/format";
import { hasActionPermission, type BusinessAccess } from "@/core/permissions/permissions";
import { DocumentJournalEntries } from "@/modules/accounting/components/document-journal-entries";
import { getLatestApprovalForEntity } from "@/modules/approvals/approval-service";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import { getSourceBankingStatus } from "@/modules/banking/banking-report-service";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import type { PartySide } from "./credit-sources";
import { creditSourcePath } from "./party-credit-service";
import { getRefund } from "./refund-service";
import { RefundViewActions } from "./refund-view-actions";
import { getSettlementEmailDefaults } from "./settlement-email";

/** What differs between the two: a customer's refund is money out, with the payments; a supplier's is money in, with the receipts. */
const SIDES = {
  customer: {
    entity: "customer_refund", document: "customer-refund", parties: "customers", payment: "Receipt", note: "Credit note",
    list: { label: "Payments", path: "purchases/payments", module: "purchases" },
  },
  supplier: {
    entity: "supplier_refund", document: "supplier-refund", parties: "suppliers", payment: "Payment", note: "Debit note",
    list: { label: "Receipts", path: "sales/receipts", module: "sales" },
  },
} as const;

/** The page of a customer or supplier refund. The route has checked that the person may open it. */
export function RefundView({ businessId, userId, access, side, refundId, notice }: {
  businessId: string;
  userId: string;
  access: BusinessAccess;
  side: PartySide;
  refundId: string;
  notice?: string;
}) {
  const record = getRefund(businessId, userId, side, refundId);
  if (!record) notFound();
  const { refund } = record;
  const text = SIDES[side];
  const { document_status: status, refund_number: number, currency_code: currency } = refund;
  const base = access.business.currency;
  const canViewAccounting = hasActionPermission(businessId, userId, "accounting", "view");
  const canViewBanking = hasActionPermission(businessId, userId, "banking", "view");
  const partyHref = `/b/${businessId}/${text.parties}/${refund.party_id}`;
  // Who can't open the list goes back to the customer or supplier.
  const back = hasActionPermission(businessId, userId, text.list.module, "view")
    ? { label: text.list.label, href: `/b/${businessId}/${text.list.path}` }
    : { label: refund.party_name, href: partyHref };
  const credits = record.lines.map((line) => ({
    id: line.sourceId,
    label: text[line.kind],
    number: line.number,
    href: `/b/${businessId}/${creditSourcePath(side, line.kind, line.sourceId)}`,
    amountMinor: line.amountMinor,
    baseAmountMinor: line.carryingMinor,
  }));
  const journal = canViewAccounting ? record.journals.find((entry) => entry.source_type === text.entity) : undefined;

  const flow: FlowStep[] = [
    {
      key: "credit",
      label: credits.length === 1 ? credits[0].label : "Credits",
      documentNumber: credits.length === 1 ? credits[0].number : `${credits.length} credits`,
      href: credits.length === 1 ? credits[0].href : undefined,
      state: "completed",
    },
    { key: "refund", label: "Refund", documentNumber: number, statusLabel: status, state: "current" },
    ...(journal
      ? [{ key: "journal", label: "Journal", documentNumber: journal.entry_number, href: `/b/${businessId}/accounting/journal/${journal.id}`, state: "completed" as const }]
      : canViewAccounting && status !== "void"
        ? [{ key: "journal", label: "Journal", state: "pending" as const }]
        : []),
  ];

  const viewBundle = getDocumentViewData(businessId, userId, access.business.name, base, text.document, refundId);
  const emailDefaults = getSettlementEmailDefaults(businessId, userId, access.business.name, text.document, {
    number,
    date: refund.date,
    status,
    amountMinor: refund.amount_minor,
    currencyCode: currency,
    partyId: refund.party_id,
    partyName: refund.party_name,
    partyEmail: refund.party_email,
  });

  return (
    <div className="page-container">
      <NoticeToast message={notice} />
      <Breadcrumbs businessId={businessId} items={[back, { label: number }]} />
      <PageHeader
        stacked
        title={number}
        titleClassName="tabular"
        badges={<>
          <StatusBadge status={status} />
          <AmendedBadge journals={record.amendmentJournals} />
        </>}
        meta={<>
          <p className="mt-2 font-medium">
            <Link href={partyHref} className="hover:text-primary hover:underline transition-colors">{refund.party_name}</Link>
          </p>
          <p className="mt-1 text-sm text-muted-foreground">{formatDate(refund.date)}</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Refund of{" "}
            {credits.map((credit, index) => (
              <Fragment key={credit.id}>
                {index > 0 && ", "}
                <Link href={credit.href} className="tabular text-primary hover:underline">{credit.number}</Link>
              </Fragment>
            ))}
          </p>
          <p className="money mt-3 text-xl font-semibold">{formatMoney(refund.amount_minor, currency)}</p>
          {currency !== base && (
            <p className="mt-1 text-sm text-muted-foreground">
              Bank {formatMoney(refund.base_amount_minor, base)} at 1 {currency} = {refund.exchange_rate_to_base} {base} · Exchange difference {formatMoney(refund.realized_fx_amount_minor, base)}
            </p>
          )}
        </>}
      >
        <RefundViewActions
          businessId={businessId}
          side={side}
          refundId={refundId}
          refundNumber={number}
          status={status}
          journalEntryId={journal?.id}
          listHref={back.href}
          paysBack={credits.map((credit) => credit.number)}
          emailDefaults={emailDefaults}
        />
      </PageHeader>
      <div className="mb-5">
        <DocumentApprovalBanner
          businessId={businessId}
          currentUserId={userId}
          isAdmin={access.membership.role === "administrator"}
          approval={getLatestApprovalForEntity(businessId, userId, text.entity, refundId)}
        />
      </div>
      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={number}
        extraTabs={attachmentsTab(businessId, userId, access, text.entity, refundId)}
      >
        <DocumentDetails flow={flow}>
          <SettlementAllocations
            title="Pays back"
            documentLabel="Credit"
            status={status}
            currencyCode={currency}
            baseCurrencyCode={base}
            rows={credits.map(({ label, ...credit }) => ({ ...credit, number: `${label} ${credit.number}` }))}
          />
          <SettlementBanking
            businessId={businessId}
            status={status}
            banking={getSourceBankingStatus(businessId, userId, text.entity, refundId)}
            canOpenBankAccount={canViewBanking}
          />
          <DocumentJournalEntries businessId={businessId} userId={userId} sources={[{ type: text.entity, id: refundId }]} />
          <PostingHistory businessId={businessId} journals={record.amendmentJournals} linkJournals={canViewAccounting} />
        </DocumentDetails>
      </DocumentViewLayout>
    </div>
  );
}

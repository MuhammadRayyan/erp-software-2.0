import { refundName } from "@/modules/documents/record-names";
import { DocumentFactLine } from "@/modules/documents/document-fact-line";
import { documentFacts } from "@/modules/documents/document-facts";
import { DetourLink } from "@/components/detour-link";
import "server-only";

import { Fragment } from "react";
import { notFound } from "next/navigation";
import { DocumentHistory } from "@/modules/history/components/document-history";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { DocumentApprovalBanner } from "@/components/approvals/document-approval-banner";
import { DocumentDetails } from "@/components/documents/document-details";
import { SettlementAllocations, SettlementBanking } from "@/components/documents/document-details-sections";
import { MONEY_LISTS } from "@/components/documents/settlement-document-config";
import type { FlowStep } from "@/components/documents/document-flow-stepper";
import { PageHeader } from "@/components/page-header";
import { StatusBadge } from "@/components/status-badge";
import Link from "@/components/ui/link";
import { formatDate, formatMoney } from "@/core/format";
import { hasActionPermission, type BusinessAccess } from "@/core/permissions/permissions";
import { DocumentJournalEntries } from "@/modules/accounting/components/document-journal-entries";
import { getLatestApprovalForEntity } from "@/modules/approvals/approval-service";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import { getSourceBankingStatus } from "@/modules/banking/banking-report-service";
import { getBankMatch } from "@/modules/banking/matching-service";
import { voidMatchText } from "@/modules/banking/words";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import type { PartySide } from "./credit-sources";
import { creditSourcePath } from "./party-credit-service";
import { getRefund } from "./refund-service";
import { SettlementDocumentViewActions } from "@/components/documents/settlement-document-actions";
import { getBusinessDb } from "@/core/db/business";
import { moneyDeleteLock } from "./settlement-edit-lock";
import { getSettlementEmailDefaults } from "./settlement-email";

/** What differs between the two: a customer's refund is money out, with the payments; a supplier's is money in, with the receipts. */
const SIDES = {
  customer: {
    entity: "customer_refund", document: "customer-refund", parties: "customers", payment: "Receipt", note: "Credit note",
    list: MONEY_LISTS.payments,
  },
  supplier: {
    entity: "supplier_refund", document: "supplier-refund", parties: "suppliers", payment: "Payment", note: "Debit note",
    list: MONEY_LISTS.receipts,
  },
} as const;

/** The page of a customer or supplier refund. The route has checked that the person may open it. */
export function RefundView({ businessId, userId, access, side, refundId }: {
  businessId: string;
  userId: string;
  access: BusinessAccess;
  side: PartySide;
  refundId: string;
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
  const listHref = `/b/${businessId}${text.list.basePath}`;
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
    { key: "refund", label: "Refund", documentNumber: number, state: "current" },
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

  const facts = documentFacts(businessId, userId, text.document, refundId);

  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: `${text.list.numberHeader}s`, href: listHref }, { label: refundName(side, refund.party_name) }]} />
      <PageHeader
        stacked
        title={<>{refundName(side, "")}<DetourLink href={partyHref} className="hover:text-primary hover:underline transition-colors">{refund.party_name}</DetourLink></>}
        badges={<StatusBadge status={status} />}
        meta={<>
          <DocumentFactLine businessId={businessId} userId={userId} kind={text.document} id={refundId} facts={facts} edits={record.edits}>
            {formatDate(refund.date)}
            {number}
            <>
              Refund of{" "}
              {credits.map((credit, index) => (
                <Fragment key={credit.id}>
                  {index > 0 && ", "}
                  <Link href={credit.href} className="tabular text-primary hover:underline">{credit.number}</Link>
                </Fragment>
              ))}
            </>
          </DocumentFactLine>
          <p className="money mt-3 text-xl font-semibold">{formatMoney(refund.amount_minor, currency)}</p>
          {currency !== base && (
            <p className="mt-1 text-sm text-muted-foreground">
              Bank {formatMoney(refund.base_amount_minor, base)} at 1 {currency} = {refund.exchange_rate_to_base} {base} · Exchange difference {formatMoney(refund.realized_fx_amount_minor, base)}
            </p>
          )}
        </>}
      >
        <SettlementDocumentViewActions
          kind={text.document}
          businessId={businessId}
          documentId={refundId}
          documentNumber={number}
          status={status}
          journalEntryId={journal?.id}
          listHref={listHref}
          reopensDocuments={credits.map((credit) => credit.number)}
          bankNote={voidMatchText(getBankMatch(businessId, userId, text.entity, refundId))}
          deleteLock={moneyDeleteLock(getBusinessDb(businessId, userId).sqlite, text.entity, { id: refundId, number, date: refund.date, documentStatus: status, currencyCode: currency })}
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
        <DocumentDetails flow={flow} madeBy={facts.madeBy}>
          <SettlementAllocations
            title="Pays back"
            documentLabel="Credit"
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
          <DocumentHistory businessId={businessId} userId={userId} type={side === "customer" ? "customer_refund" : "supplier_refund"} id={refundId} />
        </DocumentDetails>
      </DocumentViewLayout>
    </div>
  );
}

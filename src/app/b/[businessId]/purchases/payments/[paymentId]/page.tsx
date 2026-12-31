import { isDraftNumber } from "@/lib/document-name";
import { paymentName } from "@/modules/documents/record-names";
import { DocumentFactLine } from "@/modules/documents/document-fact-line";
import { documentFacts } from "@/modules/documents/document-facts";
import { DetourLink } from "@/components/detour-link";
import { closedText } from "@/modules/settlement/closed-words";
import { PageHeader } from "@/components/page-header";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import { findChequeForSettlement } from "@/modules/banking/pdc-service";
import { notFound } from "next/navigation";
import { StatusBadge } from "@/components/status-badge";
import { formatDate, formatMoney } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { getSupplierPayment } from "@/modules/supplier-payments/supplier-payment-service";
import { SettlementDocumentViewActions } from "@/components/documents/settlement-document-actions";
import { getBusinessDb } from "@/core/db/business";
import { moneyDeleteLock } from "@/modules/settlement/settlement-edit-lock";
import { getSourceBankingStatus } from "@/modules/banking/banking-report-service";
import { getBankMatch } from "@/modules/banking/matching-service";
import { voidMatchText } from "@/modules/banking/words";
import { DocumentJournalEntries } from "@/modules/accounting/components/document-journal-entries";
import { Breadcrumbs } from "@/components/breadcrumbs";
import type { FlowStep } from "@/components/documents/document-flow-stepper";
import { DocumentHistory } from "@/modules/history/components/document-history";
import { DocumentDetails } from "@/components/documents/document-details";
import { SettlementAllocations, SettlementBanking } from "@/components/documents/document-details-sections";
import { hasActionPermission } from "@/core/permissions/permissions";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { getLatestApprovalForEntity } from "@/modules/approvals/approval-service";
import { DocumentApprovalBanner } from "@/components/approvals/document-approval-banner";
import { getCreditPanelData } from "@/modules/settlement/party-credit-service";
import { UnusedMoney } from "@/modules/settlement/unused-money";
import { UsedFor } from "@/modules/settlement/used-for";
import { getSettlementEmailDefaults } from "@/modules/settlement/settlement-email";

export default async function SupplierPaymentViewPage({ params }: {
  params: Promise<{ businessId: string; paymentId: string }>;
}) {
  const { businessId, paymentId } = await params;
  const { user, access } = await requireModule(businessId, "purchases");
  const record = getSupplierPayment(businessId, user.id, paymentId);
  if (!record) notFound();
  const banking = getSourceBankingStatus(businessId, user.id, "supplier_payment", paymentId);
  const payment = record.payment;
  const status = String(payment.document_status) as "draft" | "pending_approval" | "posted" | "void";
  const number = String(payment.payment_number);
  const latestApproval = getLatestApprovalForEntity(businessId, user.id, "supplier_payment", paymentId);
  const creditPanel = status === "posted" ? getCreditPanelData(businessId, user.id, "supplier", "payment", paymentId) : null;
  const canViewAccounting = hasActionPermission(businessId, user.id, "accounting", "view");
  const canViewBanking = hasActionPermission(businessId, user.id, "banking", "view");
  const journals = canViewAccounting ? record.journals : [];
  const primaryJournal = journals.find((j) => j.source_type === "supplier_payment") ?? journals[0];

  const cheque = findChequeForSettlement(businessId, user.id, "supplier_payment", paymentId);
  const flowSteps: FlowStep[] = [
    ...(cheque ? [{ key: "cheque", label: "Cheque", documentNumber: cheque.pdcNumber, href: canViewBanking ? `/b/${businessId}/banking/pdcs/${cheque.id}` : undefined, state: "completed" as const }] : []),
    ...(record.allocations.length > 0
      ? [{
          key: "invoices",
          label: record.allocations.length === 1 ? "Purchase invoice" : "Purchase invoices",
          documentNumber:
            record.allocations.length === 1
              ? record.allocations[0].internal_number
              : `${record.allocations.length} invoices`,
          href:
            record.allocations.length === 1
              ? `/b/${businessId}/purchases/invoices/${record.allocations[0].invoice_id}`
              : undefined,
          state: "completed" as const,
        }]
      : []),
    {
      key: "payment",
      label: "Payment",
      documentNumber: number,
      state: "current",
    },
  ];

  const viewBundle = getDocumentViewData(
    businessId,
    user.id,
    access.business.name,
    access.business.currency,
    "supplier-payment",
    paymentId
  );

  const emailDefaults = getSettlementEmailDefaults(businessId, user.id, access.business.name, "supplier-payment", {
    number,
    date: String(payment.date),
    status,
    amountMinor: Number(payment.amount_minor),
    currencyCode: String(payment.currency_code),
    partyId: String(payment.supplier_id),
    partyName: String(payment.supplier_name),
    partyEmail: payment.supplier_email,
  });

  const facts = documentFacts(businessId, user.id, "supplier-payment", paymentId);

  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Payments", href: `/b/${businessId}/purchases/payments` },
          { label: paymentName(String(payment.supplier_name)) },
        ]}
      />
      <PageHeader
        stacked
        title={<>{paymentName("")}<DetourLink href={`/b/${businessId}/suppliers/${String(payment.supplier_id)}`} className="hover:text-primary hover:underline transition-colors">{String(payment.supplier_name)}</DetourLink></>}
        badges={<StatusBadge status={status} />}
        meta={<>
          <DocumentFactLine businessId={businessId} userId={user.id} kind="supplier-payment" id={paymentId} facts={facts} edits={record.edits}>
            {formatDate(String(payment.date))}
            {!isDraftNumber(number) && number}
          </DocumentFactLine>
          <p className="money mt-3 text-xl font-semibold">
            {formatMoney(Number(payment.amount_minor), String(payment.currency_code))}
          </p>
          {payment.closed_minor > 0 && (
            <p className="mt-1 text-sm text-muted-foreground">
              {closedText(payment.closed_as)} <span className="money">{formatMoney(payment.closed_minor, String(payment.currency_code))}</span>
            </p>
          )}
          {String(payment.currency_code) !== access.business.currency && (
            <p className="mt-1 text-sm text-muted-foreground">
              Bank {formatMoney(Number(payment.base_amount_minor), access.business.currency)} at 1 {String(payment.currency_code)} = {String(payment.exchange_rate_to_base)} {access.business.currency} · Exchange difference {formatMoney(Number(payment.realized_fx_amount_minor), access.business.currency)}
            </p>
          )}
        </>}
      >
        <SettlementDocumentViewActions
          kind="supplier-payment"
          businessId={businessId}
          documentId={paymentId}
          documentNumber={number}
          status={status}
          journalEntryId={primaryJournal?.id}
          listHref={`/b/${businessId}/purchases/payments`}
          reopensDocuments={record.allocations.map((allocation) => allocation.internal_number)}
          bankNote={voidMatchText(getBankMatch(businessId, user.id, "supplier_payment", paymentId))}
          deleteLock={moneyDeleteLock(getBusinessDb(businessId, user.id).sqlite, "supplier_payment", { id: paymentId, number, date: payment.date, documentStatus: status, currencyCode: payment.currency_code })}
          cameBackLock={status === "posted" ? moneyDeleteLock(getBusinessDb(businessId, user.id).sqlite, "supplier_payment", { id: paymentId, number, date: payment.date, documentStatus: status, currencyCode: payment.currency_code }, true) : null}
          emailDefaults={emailDefaults}
        />
      </PageHeader>
      <div className="mb-5">
        <DocumentApprovalBanner
          businessId={businessId}
          currentUserId={user.id}
          isAdmin={access.membership.role === "administrator"}
          approval={latestApproval}
        />
      </div>

      {creditPanel && <UnusedMoney businessId={businessId} side="supplier" of={{ partyId: creditPanel.partyId, currencyCode: creditPanel.currencyCode, source: { kind: creditPanel.kind, sourceId: creditPanel.sourceId } }} minorUnit={creditPanel.minorUnit} unusedMinor={creditPanel.unallocatedMinor} canUse={creditPanel.canUse} />}
      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={number}
        extraTabs={attachmentsTab(businessId, user.id, access, "supplier_payment", paymentId)}
      >
        <DocumentDetails flow={flowSteps} madeBy={facts.madeBy}>
          {creditPanel ? <UsedFor businessId={businessId} side="supplier" {...creditPanel} /> : (
            <SettlementAllocations
              documentLabel="Purchase invoice"
              currencyCode={String(payment.currency_code)}
              baseCurrencyCode={access.business.currency}
              rows={record.allocations.map((allocation) => ({ id: allocation.id, href: `/b/${businessId}/purchases/invoices/${allocation.invoice_id}`, number: allocation.internal_number, amountMinor: allocation.amount_minor, baseAmountMinor: allocation.base_carrying_amount_released }))}
            />
          )}
          <SettlementBanking businessId={businessId} status={status} banking={banking} canOpenBankAccount={canViewBanking} />
          <DocumentJournalEntries businessId={businessId} userId={user.id} sources={[{ type: "supplier_payment", id: paymentId }]} />
          <DocumentHistory businessId={businessId} userId={user.id} type="supplier_payment" id={paymentId} />
        </DocumentDetails>
      </DocumentViewLayout>
    </div>
  );
}

import { isDraftNumber } from "@/lib/document-name";
import { receiptName } from "@/modules/documents/record-names";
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
import { getReceipt } from "@/modules/receipts/receipt-service";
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
import { AdvanceLine } from "@/modules/settlement/advance-line";
import { vatRegisteredToday } from "@/modules/tax/tax-settings-service";
import { UsedFor } from "@/modules/settlement/used-for";
import { getSettlementEmailDefaults } from "@/modules/settlement/settlement-email";

export default async function ReceiptViewPage({ params }: {
  params: Promise<{ businessId: string; receiptId: string }>;
}) {
  const { businessId, receiptId } = await params;
  const { user, access } = await requireModule(businessId, "sales");
  const record = getReceipt(businessId, user.id, receiptId);
  if (!record) notFound();
  const banking = getSourceBankingStatus(businessId, user.id, "receipt", receiptId);
  const receipt = record.receipt;
  const status = String(receipt.document_status) as "draft" | "pending_approval" | "posted" | "void";
  const number = String(receipt.receipt_number);
  const latestApproval = getLatestApprovalForEntity(businessId, user.id, "receipt", receiptId);
  const creditPanel = status === "posted" ? getCreditPanelData(businessId, user.id, "customer", "payment", receiptId) : null;
  const canViewAccounting = hasActionPermission(businessId, user.id, "accounting", "view");
  const canViewBanking = hasActionPermission(businessId, user.id, "banking", "view");
  const journals = canViewAccounting ? record.journals : [];
  const primaryJournal = journals.find((j) => j.source_type === "receipt") ?? journals[0];

  const cheque = findChequeForSettlement(businessId, user.id, "receipt", receiptId);
  const flowSteps: FlowStep[] = [
    ...(cheque ? [{ key: "cheque", label: "Cheque", documentNumber: cheque.pdcNumber, href: canViewBanking ? `/b/${businessId}/banking/pdcs/${cheque.id}` : undefined, state: "completed" as const }] : []),
    ...(record.allocations.length > 0
      ? [{
          key: "invoices",
          label: record.allocations.length === 1 ? "Sales invoice" : "Sales invoices",
          documentNumber:
            record.allocations.length === 1
              ? record.allocations[0].invoice_number
              : `${record.allocations.length} invoices`,
          href:
            record.allocations.length === 1
              ? `/b/${businessId}/sales/invoices/${record.allocations[0].invoice_id}`
              : undefined,
          state: "completed" as const,
        }]
      : []),
    {
      key: "receipt",
      label: "Receipt",
      documentNumber: number,
      state: "current",
    },
  ];

  const viewBundle = getDocumentViewData(
    businessId,
    user.id,
    access.business.name,
    access.business.currency,
    "sales-receipt",
    receiptId
  );

  const emailDefaults = getSettlementEmailDefaults(businessId, user.id, access.business.name, "receipt", {
    number,
    date: String(receipt.date),
    status,
    amountMinor: Number(receipt.amount_minor),
    currencyCode: String(receipt.currency_code),
    partyId: String(receipt.customer_id),
    partyName: String(receipt.customer_name),
    partyEmail: receipt.customer_email,
  });

  const facts = documentFacts(businessId, user.id, "sales-receipt", receiptId);

  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Receipts", href: `/b/${businessId}/sales/receipts` },
          { label: receiptName(String(receipt.customer_name)) },
        ]}
      />
      <PageHeader
        stacked
        title={<>{receiptName("")}<DetourLink href={`/b/${businessId}/customers/${String(receipt.customer_id)}`} className="hover:text-primary hover:underline transition-colors">{String(receipt.customer_name)}</DetourLink></>}
        badges={<StatusBadge status={status} />}
        meta={<>
          <DocumentFactLine businessId={businessId} userId={user.id} kind="sales-receipt" id={receiptId} facts={facts} edits={record.edits}>
            {formatDate(String(receipt.date))}
            {!isDraftNumber(number) && number}
          </DocumentFactLine>
          <p className="money mt-3 text-xl font-semibold">
            {formatMoney(Number(receipt.amount_minor), String(receipt.currency_code))}
          </p>
          {receipt.closed_minor > 0 && (
            <p className="mt-1 text-sm text-muted-foreground">
              {closedText(receipt.closed_as)} <span className="money">{formatMoney(receipt.closed_minor, String(receipt.currency_code))}</span>
            </p>
          )}
          {String(receipt.currency_code) !== access.business.currency && (
            <p className="mt-1 text-sm text-muted-foreground">
              Bank {formatMoney(Number(receipt.base_amount_minor), access.business.currency)} at 1 {String(receipt.currency_code)} = {String(receipt.exchange_rate_to_base)} {access.business.currency} · Exchange difference {formatMoney(Number(receipt.realized_fx_amount_minor), access.business.currency)}
            </p>
          )}
        </>}
      >
        <SettlementDocumentViewActions
          kind="sales-receipt"
          businessId={businessId}
          documentId={receiptId}
          documentNumber={number}
          status={status}
          journalEntryId={primaryJournal?.id}
          listHref={`/b/${businessId}/sales/receipts`}
          reopensDocuments={record.allocations.map((allocation) => allocation.invoice_number)}
          bankNote={voidMatchText(getBankMatch(businessId, user.id, "receipt", receiptId))}
          deleteLock={moneyDeleteLock(getBusinessDb(businessId, user.id).sqlite, "receipt", { id: receiptId, number, date: receipt.date, documentStatus: status, currencyCode: receipt.currency_code })}
          cameBackLock={status === "posted" ? moneyDeleteLock(getBusinessDb(businessId, user.id).sqlite, "receipt", { id: receiptId, number, date: receipt.date, documentStatus: status, currencyCode: receipt.currency_code }, true) : null}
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

      {creditPanel && <UnusedMoney businessId={businessId} side="customer" of={{ partyId: creditPanel.partyId, currencyCode: creditPanel.currencyCode, source: { kind: creditPanel.kind, sourceId: creditPanel.sourceId } }} minorUnit={creditPanel.minorUnit} unusedMinor={creditPanel.unallocatedMinor} canUse={creditPanel.canUse}>
        {!creditPanel.applications.length && !creditPanel.refunds.length && vatRegisteredToday(businessId, user.id) && <AdvanceLine href={`/b/${businessId}/sales/invoices/new?receiptId=${receiptId}`} />}
      </UnusedMoney>}
      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={number}
        extraTabs={attachmentsTab(businessId, user.id, access, "receipt", receiptId)}
      >
        <DocumentDetails flow={flowSteps} madeBy={facts.madeBy}>
          {creditPanel ? <UsedFor businessId={businessId} side="customer" {...creditPanel} /> : (
            <SettlementAllocations
              documentLabel="Sales invoice"
              currencyCode={String(receipt.currency_code)}
              baseCurrencyCode={access.business.currency}
              rows={record.allocations.map((allocation) => ({ id: allocation.id, href: `/b/${businessId}/sales/invoices/${allocation.invoice_id}`, number: allocation.invoice_number, amountMinor: allocation.amount_minor, baseAmountMinor: allocation.base_carrying_amount_released }))}
            />
          )}
          <SettlementBanking businessId={businessId} status={status} banking={banking} canOpenBankAccount={canViewBanking} />
          <DocumentJournalEntries businessId={businessId} userId={user.id} sources={[{ type: "receipt", id: receiptId }]} />
          <DocumentHistory businessId={businessId} userId={user.id} type="receipt" id={receiptId} />
        </DocumentDetails>
      </DocumentViewLayout>
    </div>
  );
}

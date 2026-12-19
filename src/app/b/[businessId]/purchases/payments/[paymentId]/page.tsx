import { PageHeader } from "@/components/page-header";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import Link from "@/components/ui/link";
import { findChequeForSettlement } from "@/modules/banking/pdc-service";
import { notFound } from "next/navigation";
import { StatusBadge } from "@/components/status-badge";
import { formatDate, formatMoney, getBusinessTodayIso } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { getSupplierPayment } from "@/modules/supplier-payments/supplier-payment-service";
import { SupplierPaymentViewActions } from "@/modules/supplier-payments/supplier-payment-view-actions";
import { getSourceBankingStatus } from "@/modules/banking/banking-report-service";
import { Breadcrumbs } from "@/components/breadcrumbs";
import type { FlowStep } from "@/components/documents/document-flow-stepper";
import { DocumentDetails } from "@/components/documents/document-details";
import { DetailsLinks, SettlementAllocations, SettlementBanking } from "@/components/documents/document-details-sections";
import { hasActionPermission } from "@/core/permissions/permissions";
import { LinkedProformas } from "@/modules/proformas/linked-proformas";
import { getPurchaseProforma } from "@/modules/purchase-proformas/proforma-service";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { getLatestApprovalForEntity } from "@/modules/approvals/approval-service";
import { DocumentApprovalBanner } from "@/components/approvals/document-approval-banner";
import { NoticeToast } from "@/components/notice-toast";
import { getCreditPanelData } from "@/modules/settlement/party-credit-service";
import { PartyCreditPanel } from "@/modules/settlement/party-credit-panel";

export default async function SupplierPaymentViewPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string; paymentId: string }>;
  searchParams: Promise<{ notice?: string }>;
}) {
  const { businessId, paymentId } = await params;
  const query = await searchParams;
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
  // The pro forma this was paid against, if any: shown for reference only.
  const proforma = payment.purchase_proforma_id ? getPurchaseProforma(businessId, user.id, payment.purchase_proforma_id)?.proforma : undefined;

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
              : `${record.allocations.length} bills`,
          href:
            record.allocations.length === 1
              ? `/b/${businessId}/purchases/invoices/${record.allocations[0].invoice_id}`
              : undefined,
          state: "completed" as const,
        }]
      : []),
    {
      key: "payment",
      label: "Supplier payment",
      documentNumber: number,
      statusLabel: status,
      state: "current",
    },
    ...(primaryJournal
      ? [{
          key: "journal",
          label: "Journal",
          documentNumber: primaryJournal.entry_number,
          href: `/b/${businessId}/accounting/journal/${primaryJournal.id}`,
          state: "completed" as const,
        }]
      : canViewAccounting && status !== "void"
        ? [{ key: "journal", label: "Journal", state: "pending" as const }]
        : []),
  ];

  const viewBundle = getDocumentViewData(
    businessId,
    user.id,
    access.business.name,
    access.business.currency,
    "purchase-payment",
    paymentId
  );

  return (
    <div className="page-container">
      <NoticeToast message={query.notice} />
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Supplier payments", href: `/b/${businessId}/purchases/payments` },
          { label: number },
        ]}
      />
      <PageHeader
        stacked
        title={number}
        titleClassName="tabular"
        badges={<>
          <StatusBadge status={status} />
        </>}
        meta={<>
          <p className="mt-2 font-medium">
            <Link href={`/b/${businessId}/suppliers/${String(payment.supplier_id)}`} className="hover:text-primary hover:underline transition-colors">
              {String(payment.supplier_name)}
            </Link>
          </p>
          <p className="mt-1 text-sm text-muted-foreground">{formatDate(String(payment.date))}</p>
          <p className="money mt-3 text-xl font-semibold">
            {formatMoney(Number(payment.amount_minor), String(payment.currency_code))}
          </p>
          {String(payment.currency_code) !== access.business.currency && (
            <p className="mt-1 text-sm text-muted-foreground">
              Bank {formatMoney(Number(payment.base_amount_minor), access.business.currency)} at 1 {String(payment.currency_code)} = {String(payment.exchange_rate_to_base)} {access.business.currency} · Exchange difference {formatMoney(Number(payment.realized_fx_amount_minor), access.business.currency)}
            </p>
          )}
        </>}
      >
        <SupplierPaymentViewActions businessId={businessId} paymentId={paymentId} paymentNumber={number} status={status} journalEntryId={primaryJournal?.id ?? null} reopensInvoices={record.allocations.map((allocation) => allocation.internal_number)} />
      </PageHeader>
      <div className="mb-5">
        <DocumentApprovalBanner
          businessId={businessId}
          currentUserId={user.id}
          isAdmin={access.membership.role === "administrator"}
          approval={latestApproval}
        />
      </div>

      {creditPanel && (
        <div className="no-print">
          <PartyCreditPanel businessId={businessId} side="supplier" baseCurrencyCode={access.business.currency} today={getBusinessTodayIso()} {...creditPanel} />
        </div>
      )}
      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={number}
        extraTabs={attachmentsTab(businessId, user.id, access, "supplier_payment", paymentId)}
      >
        <DocumentDetails flow={flowSteps}>
          {!creditPanel && (
            <SettlementAllocations
              businessId={businessId}
              side="purchases"
              status={status}
              currencyCode={String(payment.currency_code)}
              baseCurrencyCode={access.business.currency}
              rows={record.allocations.map((allocation) => ({ id: allocation.id, invoiceId: allocation.invoice_id, invoiceNumber: allocation.internal_number, amountMinor: allocation.amount_minor, baseAmountMinor: allocation.base_carrying_amount_released }))}
            />
          )}
          {proforma && (
            <LinkedProformas
              businessId={businessId}
              side="purchases"
              rows={[{ id: proforma.id, proforma_number: proforma.proformaNumber, proforma_date: proforma.proformaDate, document_status: proforma.documentStatus, request_mode: proforma.requestMode, request_value: proforma.requestValue, request_total_minor: proforma.requestTotalMinor, currency_code: proforma.currencyCode }]}
            />
          )}
          <SettlementBanking businessId={businessId} status={status} banking={banking} canOpenBankAccount={canViewBanking} />
          <DetailsLinks
            title="Generated journal"
            links={journals.map((journal) => ({ key: journal.id, label: journal.source_type === "supplier_payment" ? "Original" : "Reversal", number: journal.entry_number, href: `/b/${businessId}/accounting/journal/${journal.id}` }))}
          />
        </DocumentDetails>
      </DocumentViewLayout>
    </div>
  );
}

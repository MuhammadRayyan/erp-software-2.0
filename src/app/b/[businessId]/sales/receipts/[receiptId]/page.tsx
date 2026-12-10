import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { findChequeForSettlement } from "@/modules/banking/pdc-service";
import { notFound } from "next/navigation";
import { StatusBadge } from "@/components/status-badge";
import { formatDate, formatMoney, getBusinessTodayIso } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { getReceipt } from "@/modules/receipts/receipt-service";
import { ReceiptViewActions } from "@/modules/receipts/receipt-view-actions";
import { getSourceBankingStatus } from "@/modules/banking/banking-report-service";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { DocumentFlowStepper, type FlowStep } from "@/components/documents/document-flow-stepper";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { getLatestApprovalForEntity } from "@/modules/approvals/approval-service";
import { DocumentApprovalBanner } from "@/components/approvals/document-approval-banner";
import { NoticeToast } from "@/components/notice-toast";
import { getCreditPanelData } from "@/modules/settlement/party-credit-service";
import { PartyCreditPanel } from "@/modules/settlement/party-credit-panel";

export default async function ReceiptViewPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string; receiptId: string }>;
  searchParams: Promise<{ notice?: string }>;
}) {
  const { businessId, receiptId } = await params;
  const query = await searchParams;
  const { user, access } = await requireModule(businessId, "sales");
  const record = getReceipt(businessId, user.id, receiptId);
  if (!record) notFound();
  const banking = getSourceBankingStatus(businessId, user.id, "receipt", receiptId);
  const receipt = record.receipt;
  const status = String(receipt.document_status) as "draft" | "pending_approval" | "posted" | "void";
  const number = String(receipt.receipt_number);
  const latestApproval = getLatestApprovalForEntity(businessId, user.id, "receipt", receiptId);
  const primaryJournal = record.journals.find((j) => j.source_type === "receipt") ?? record.journals[0];
  const creditPanel = status === "posted" ? getCreditPanelData(businessId, user.id, "customer", "payment", receiptId) : null;

  const cheque = findChequeForSettlement(businessId, user.id, "receipt", receiptId);
  const flowSteps: FlowStep[] = [
    ...(cheque ? [{ key: "cheque", label: "Cheque", documentNumber: cheque.pdcNumber, href: `/b/${businessId}/banking/pdcs/${cheque.id}`, state: "completed" as const }] : []),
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
      : status !== "void"
        ? [{ key: "journal", label: "Journal", state: "pending" as const }]
        : []),
  ];

  const viewBundle = getDocumentViewData(
    businessId,
    user.id,
    access.business.name,
    access.business.currency,
    "sales-receipt",
    receiptId
  );

  return (
    <div className="page-container">
      <NoticeToast message={query.notice} />
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Receipts", href: `/b/${businessId}/sales/receipts` },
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
            <Link href={`/b/${businessId}/customers/${String(receipt.customer_id)}`} className="hover:text-primary hover:underline transition-colors">
              {String(receipt.customer_name)}
            </Link>
          </p>
          <p className="mt-1 text-sm text-muted-foreground">{formatDate(String(receipt.date))}</p>
          <p className="money mt-3 text-xl font-semibold">
            {formatMoney(Number(receipt.amount_minor), String(receipt.currency_code))}
          </p>
          {String(receipt.currency_code) !== access.business.currency && (
            <p className="mt-1 text-sm text-muted-foreground">
              Bank {formatMoney(Number(receipt.base_amount_minor), access.business.currency)} at 1 {String(receipt.currency_code)} = {String(receipt.exchange_rate_to_base)} {access.business.currency} · Realized FX {formatMoney(Number(receipt.realized_fx_amount_minor), access.business.currency)}
            </p>
          )}
        </>}
      >
        <ReceiptViewActions businessId={businessId} receiptId={receiptId} receiptNumber={number} status={status} journalEntryId={primaryJournal?.id ?? null} reopensInvoices={record.allocations.map((allocation) => allocation.invoice_number)} />
      </PageHeader>
      {(record.allocations.length > 0 || Boolean(primaryJournal)) && (
        <DocumentFlowStepper steps={flowSteps} className="no-print" />
      )}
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
          <PartyCreditPanel businessId={businessId} side="customer" baseCurrencyCode={access.business.currency} today={getBusinessTodayIso()} {...creditPanel} />
        </div>
      )}
      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={number}
      >
        <article className="rounded-lg border border-border bg-surface-raised p-5 sm:p-7">
          <dl className="grid gap-4 border-b border-border pb-6 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div><dt className="text-xs text-muted-foreground">Customer</dt><dd className="mt-1"><Link href={`/b/${businessId}/customers/${String(receipt.customer_id)}`} className="font-medium text-primary hover:underline">{String(receipt.customer_name)}</Link></dd></div>
            <div><dt className="text-xs text-muted-foreground">Bank / cash account</dt><dd className="mt-1">{receipt.bank_account_code ? `${receipt.bank_account_code} · ` : ""}{String(receipt.bank_account_name)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Reference</dt><dd className="mt-1">{String(receipt.reference ?? "—")}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Description</dt><dd className="mt-1">{String(receipt.description ?? "—")}</dd></div>
          </dl>
          {!creditPanel && (
          <section className="mt-6">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">Allocations</h2>
              {record.allocations.length > 0 && (
                <span className="text-xs text-muted-foreground">
                  {record.allocations.length} invoice{record.allocations.length === 1 ? "" : "s"} settled · Total allocated: {formatMoney(receipt.total_allocated_minor, String(receipt.currency_code))}
                </span>
              )}
            </div>
            {record.allocations.length > 0 ? (
              <div className="mt-3 overflow-x-auto rounded-md border border-border">
                <table className="data-table min-w-table-md">
                  <thead>
                    <tr>
                      <th>Sales invoice</th>
                      <th className="text-right!">Foreign allocated</th>
                      <th className="text-right!">Base carrying released</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {record.allocations.map((allocation) => (
                      <tr key={allocation.id}>
                        <td>
                          <Link href={`/b/${businessId}/sales/invoices/${allocation.invoice_id}`} className="tabular font-medium text-primary hover:underline">
                            {allocation.invoice_number}
                          </Link>
                        </td>
                        <td className="money text-right">{formatMoney(allocation.amount_minor, String(receipt.currency_code))}</td>
                        <td className="money text-right">{formatMoney(allocation.base_carrying_amount_released, access.business.currency)}</td>
                        <td>
                          {status === "posted"
                            ? "Active"
                            : status === "pending_approval"
                              ? "Pending approval"
                              : status === "draft"
                                ? "Draft"
                                : "Released by reversal"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="mt-3 rounded-md border border-dashed border-border bg-surface-muted/30 p-4 text-center text-sm text-muted-foreground">
                Not allocated to any invoice.
              </div>
            )}
          </section>
          )}
          <section className="mt-6 border-t border-border pt-5"><h2 className="text-sm font-semibold">Banking</h2><dl className="mt-3 grid gap-4 text-sm sm:grid-cols-3"><div><dt className="text-xs text-muted-foreground">Bank account</dt><dd className="mt-1">{banking?.bank_account_id && access.modules.includes("banking") ? <Link href={`/b/${businessId}/banking/accounts/${banking.bank_account_id}`} className="font-medium text-primary hover:underline">{banking.bank_account_name}</Link> : banking?.bank_account_name || "GL account not mapped"}</dd></div><div><dt className="text-xs text-muted-foreground">Statement match</dt><dd className="mt-1">{banking?.statement_line_id ? `Matched ${banking.statement_date ? formatDate(banking.statement_date) : ""}` : "Not matched"}</dd></div><div><dt className="text-xs text-muted-foreground">Reconciliation</dt><dd className="mt-1">{banking?.reconciled ? "Reconciled" : "Outstanding"}</dd></div></dl></section>
          <section className="mt-6 border-t border-border pt-5"><h2 className="text-sm font-semibold">Generated journal</h2><div className="mt-3 flex flex-wrap gap-3">{record.journals.map((journal) => <Link key={journal.id} href={`/b/${businessId}/accounting/journal/${journal.id}`} className="rounded-md border border-border bg-surface px-3 py-2 text-sm font-medium text-primary hover:underline">{journal.source_type === "receipt" ? "Original" : "Reversal"}: {journal.entry_number}</Link>)}</div></section>
        </article>
      </DocumentViewLayout>
    </div>
  );
}

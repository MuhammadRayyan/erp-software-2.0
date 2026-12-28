import { PageHeader } from "@/components/page-header";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { NoticeToast } from "@/components/notice-toast";
import { requireModule } from "@/core/permissions/require-module";
import { draftNoteNeedsApprover, PURCHASE_NOTES } from "@/modules/documents/engine/invoice-notes";
import { hasActionPermission } from "@/core/permissions/permissions";
import { formatDate, formatMoney, getCurrencyMinorUnit } from "@/core/format";
import { getDebitNote } from "@/modules/debit-notes/debit-note-service";
import { StatusBadge } from "@/components/status-badge";
import { DebitNoteViewActions } from "@/modules/debit-notes/debit-note-view-actions";
import { buildDocumentEmailContext, buildDocumentEmailDefaults } from "@/modules/email/email-defaults";
import { DocumentJournalEntries } from "@/modules/accounting/components/document-journal-entries";
import { Breadcrumbs } from "@/components/breadcrumbs";
import type { FlowStep } from "@/components/documents/document-flow-stepper";
import { DocumentDetails } from "@/components/documents/document-details";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { getNoteCreditPanelData } from "@/modules/settlement/party-credit-service";
import { PartyCreditPanel } from "@/modules/settlement/party-credit-panel";
import { getBusinessTodayIso } from "@/core/format";

export default async function DebitNoteViewPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string; debitNoteId: string }>;
  searchParams: Promise<{ notice?: string }>;
}) {
  const { businessId, debitNoteId } = await params;
  const { notice } = await searchParams;
  const { user, access } = await requireModule(businessId, "purchases");
  const record = getDebitNote(businessId, user.id, debitNoteId);
  if (!record) notFound();
  const { note, journal } = record;
  const currency = note.currencyCode;
  const currencyMinorUnit = getCurrencyMinorUnit(currency);
  const creditPanel = getNoteCreditPanelData(businessId, user.id, "supplier", debitNoteId);
  const canViewAccounting = hasActionPermission(businessId, user.id, "accounting", "view");

  const flowSteps: FlowStep[] = [
    ...(note.purchaseInvoiceId
      ? [{
          key: "invoice",
          label: "Purchase invoice",
          documentNumber: note.purchaseInvoiceNumber ?? undefined,
          href: `/b/${businessId}/purchases/invoices/${note.purchaseInvoiceId}`,
          state: "completed" as const,
        }]
      : []),
    {
      key: "debit-note",
      label: "Debit note",
      documentNumber: note.debitNoteNumber,
      statusLabel: note.documentStatus,
      state: "current" as const,
    },
    ...(journal
      ? [{
          key: "journal",
          label: "Journal",
          documentNumber: journal.entryNumber,
          href: canViewAccounting ? `/b/${businessId}/accounting/journal/${journal.id}` : undefined,
          state: "completed" as const,
        }]
      : note.documentStatus !== "void"
        ? [{ key: "journal", label: "Journal", state: "pending" as const }]
        : []),
  ];

  const viewBundle = getDocumentViewData(
    businessId,
    user.id,
    access.business.name,
    access.business.currency,
    "debit-note",
    debitNoteId
  );

  const emailContext = buildDocumentEmailContext(
    access.business.name,
    "Debit Note",
    {
      currencyCode: note.currencyCode,
      documentNumber: note.debitNoteNumber,
      documentDate: note.debitNoteDate,
      dueDate: "-",
      partyName: note.supplierName,
      totalMinor: note.totalMinor,
    },
    note.supplierEmail ?? ""
  );
  const emailDefaults = buildDocumentEmailDefaults(emailContext, note.supplierEmail ?? "", { businessId, userId: user.id });

  return (
    <div className="page-container">
      <NoticeToast message={notice} />
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Debit notes", href: `/b/${businessId}/purchases/debit-notes` },
          { label: note.debitNoteNumber },
        ]}
      />
      <PageHeader
        stacked
        title={note.debitNoteNumber}
        titleClassName="tabular"
        badges={<>
          <StatusBadge status={note.documentStatus} />
        </>}
        meta={<>
          <p className="mt-2 text-base font-medium">
            <Link href={`/b/${businessId}/suppliers/${note.supplierId}`} className="hover:text-primary hover:underline transition-colors">
              {note.supplierName}
            </Link>
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            Date: {formatDate(note.debitNoteDate)}
          </p>
          <div className="mt-3 flex flex-wrap items-baseline gap-x-5 gap-y-1">
            <span className="money text-xl font-semibold">{formatMoney(note.totalMinor, currency, currencyMinorUnit)}</span>
          </div>
        </>}
      >
        <DebitNoteViewActions
          businessId={businessId}
          noteId={note.id}
          debitNoteNumber={note.debitNoteNumber}
          documentStatus={note.documentStatus}
          journalEntryId={note.journalEntryId ?? null}
          emailDefaults={emailDefaults}
          needsApproval={draftNoteNeedsApprover(businessId, user.id, PURCHASE_NOTES, note, record.lines)}
        />
      </PageHeader>
      {creditPanel && (
        <div className="no-print">
          <PartyCreditPanel businessId={businessId} side="supplier" today={getBusinessTodayIso()} {...creditPanel} />
        </div>
      )}

      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={note.debitNoteNumber}
        extraTabs={attachmentsTab(businessId, user.id, access, "debit_note", debitNoteId)}
      >
        <DocumentDetails flow={flowSteps}>
          <DocumentJournalEntries businessId={businessId} userId={user.id} sources={[{ type: "debit_note", id: debitNoteId }]} />
        </DocumentDetails>
      </DocumentViewLayout>
    </div>
  );
}

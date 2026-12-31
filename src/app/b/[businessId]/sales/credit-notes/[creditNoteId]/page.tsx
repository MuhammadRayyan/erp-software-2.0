import { documentTitle } from "@/lib/document-name";
import { DocumentHistory } from "@/modules/history/components/document-history";
import { DocumentFactLine } from "@/modules/documents/document-fact-line";
import { documentFacts } from "@/modules/documents/document-facts";
import { CustomerChangedNotice } from "@/components/documents/customer-changed-notice";
import { customerDetailsChanged } from "@/modules/documents/buyer-details-service";
import { getBusinessDb } from "@/core/db/business";
import { noteVoidLock } from "@/modules/documents/engine/note-edit-lock";
import { DetourLink } from "@/components/detour-link";
import { PageHeader } from "@/components/page-header";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { StatusBadge } from "@/components/status-badge";
import { formatDate, formatMoney } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { draftNoteNeedsApprover, SALES_NOTES } from "@/modules/documents/engine/invoice-notes";
import { getCreditNote } from "@/modules/sales-credit-notes/credit-note-service";
import { CreditNoteViewActions } from "@/modules/sales-credit-notes/credit-note-view-actions";
import { buildDocumentEmailContext, buildDocumentEmailDefaults } from "@/modules/email/email-defaults";
import { DocumentJournalEntries } from "@/modules/accounting/components/document-journal-entries";
import { Breadcrumbs } from "@/components/breadcrumbs";
import type { FlowStep } from "@/components/documents/document-flow-stepper";
import { DocumentDetails } from "@/components/documents/document-details";
import { getDocumentViewData } from "@/modules/document-templates/document-data-extractor";
import { DocumentViewLayout } from "@/modules/document-templates/components/document-view-layout";
import { getNoteCreditPanelData } from "@/modules/settlement/party-credit-service";
import { UnusedMoney } from "@/modules/settlement/unused-money";
import { UsedFor } from "@/modules/settlement/used-for";
import { EInvoiceAttentionNotice, EInvoiceHeaderBadge, eInvoiceViewTab } from "@/modules/einvoicing/ui/einvoice-tab";
import { eInvoiceSourceLock, getEInvoicePanel, missingOnDraft } from "@/modules/einvoicing/einvoice-service";
import { MissingDetailsLine } from "@/modules/einvoicing/ui/missing-details";

export default async function CreditNoteViewPage({ params }: { params: Promise<{ businessId: string; creditNoteId: string }> }) {
  const { businessId, creditNoteId } = await params;
  const { user, access } = await requireModule(businessId, "sales");
  const record = getCreditNote(businessId, user.id, creditNoteId);
  if (!record) notFound();
  const { note, customer, invoice, lines } = record;
  const currency = note.currencyCode;
  const facts = documentFacts(businessId, user.id, "sales-credit-note", creditNoteId);
  const creditPanel = getNoteCreditPanelData(businessId, user.id, "customer", creditNoteId);

  const flowSteps: FlowStep[] = [
    {
      key: "invoice",
      label: "Sales invoice",
      documentNumber: invoice.invoiceNumber,
      href: `/b/${businessId}/sales/invoices/${invoice.id}`,
      state: "completed",
    },
    {
      key: "credit-note",
      label: "Credit note",
      documentNumber: note.creditNoteNumber,
      state: "current",
    },
  ];

  const viewBundle = getDocumentViewData(
    businessId,
    user.id,
    access.business.name,
    access.business.currency,
    "sales-credit-note",
    creditNoteId
  );

  const emailContext = buildDocumentEmailContext(
    access.business.name,
    "Sales Credit Note",
    {
      currencyCode: note.currencyCode,
      documentNumber: note.creditNoteNumber,
      documentDate: note.date,
      dueDate: "-",
      partyName: customer.name,
      totalMinor: note.totalMinor,
    },
    customer.email ?? ""
  );
  const emailDefaults = buildDocumentEmailDefaults(emailContext, customer.email ?? "", { businessId, userId: user.id });

  const eInvoice = getEInvoicePanel(businessId, user.id, "sales_credit_note", note.id);
  const eInvoiceLock = eInvoiceSourceLock(businessId, user.id, "sales_credit_note", note.id);
  const eInvoiceTab = eInvoiceViewTab({ businessId, panel: eInvoice, sourceType: "sales_credit_note", sourceId: note.id, number: note.creditNoteNumber, editHref: `/b/${businessId}/sales/credit-notes/${note.id}/edit` });
  const title = documentTitle(note.creditNoteNumber, "credit note");
  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Sales credit notes", href: `/b/${businessId}/sales/credit-notes` },
          { label: title },
        ]}
      />
      <PageHeader
        stacked
        title={title}
        titleClassName="tabular"
        badges={<>{(title === note.creditNoteNumber || note.documentStatus !== "draft") && <StatusBadge status={note.documentStatus} />}<EInvoiceHeaderBadge panel={eInvoice} /></>}
        meta={<>
          <p className="mt-2 text-base font-medium">
            <DetourLink href={`/b/${businessId}/customers/${customer.id}`} className="hover:text-primary hover:underline transition-colors">
              {customer.name}
            </DetourLink>
          </p>
          <DocumentFactLine businessId={businessId} userId={user.id} kind="sales-credit-note" id={creditNoteId} facts={facts}>
            {`Credit date: ${formatDate(note.date)}`}
            <>For invoice <Link className="tabular text-primary hover:underline" href={`/b/${businessId}/sales/invoices/${invoice.id}`}>{invoice.invoiceNumber}</Link></>
          </DocumentFactLine>
          <p className="money mt-3 text-xl font-semibold">{formatMoney(note.totalMinor, currency)}</p>
          {eInvoiceLock && note.documentStatus === "posted" && <p className="mt-2 text-sm text-muted-foreground">{eInvoiceLock}</p>}
        </>}
      >
        <CreditNoteViewActions businessId={businessId} noteId={note.id} creditNoteNumber={note.creditNoteNumber} documentStatus={note.documentStatus} journalEntryId={record.journal?.id ?? null} emailDefaults={emailDefaults} eInvoiceLock={eInvoiceLock} voidLock={note.documentStatus === "posted" ? noteVoidLock(getBusinessDb(businessId, user.id).sqlite, SALES_NOTES, { ...note, number: note.creditNoteNumber, invoiceId: note.sourceInvoiceId }) : null} needsApproval={draftNoteNeedsApprover(businessId, user.id, SALES_NOTES, note, lines)} />
      </PageHeader>
      {customerDetailsChanged(businessId, user.id, "sales_credit_note", creditNoteId) && <CustomerChangedNotice businessId={businessId} source="sales_credit_note" documentId={creditNoteId} />}
      <EInvoiceAttentionNotice panel={eInvoice} />
      <MissingDetailsLine businessId={businessId} missing={missingOnDraft(businessId, user.id, "sales_credit_note", creditNoteId)} editHref={`/b/${businessId}/sales/credit-notes/${creditNoteId}/edit`} className="no-print mb-4" />
      {creditPanel && <UnusedMoney businessId={businessId} side="customer" of={{ partyId: creditPanel.partyId, currencyCode: creditPanel.currencyCode, source: { kind: creditPanel.kind, sourceId: creditPanel.sourceId } }} minorUnit={creditPanel.minorUnit} unusedMinor={creditPanel.unallocatedMinor} canUse={creditPanel.canUse} />}

      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={note.creditNoteNumber}
        extraTabs={[...(eInvoiceTab ? [eInvoiceTab] : []), ...attachmentsTab(businessId, user.id, access, "sales_credit_note", creditNoteId)]}
      >
        <DocumentDetails flow={flowSteps} madeBy={facts.madeBy}>
          {creditPanel && <UsedFor businessId={businessId} side="customer" {...creditPanel} />}
          <DocumentJournalEntries businessId={businessId} userId={user.id} sources={[{ type: "sales_credit_note", id: creditNoteId }]} />
          <DocumentHistory businessId={businessId} userId={user.id} type="sales_credit_note" id={creditNoteId} />
        </DocumentDetails>
      </DocumentViewLayout>
    </div>
  );
}

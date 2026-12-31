import { documentTitle } from "@/lib/document-name";
import { purchaseDocumentName } from "@/modules/documents/engine/purchase-document-name";
import { DocumentHistory } from "@/modules/history/components/document-history";
import { DocumentFactLine } from "@/modules/documents/document-fact-line";
import { documentFacts } from "@/modules/documents/document-facts";
import { Callout } from "@/components/ui/callout";
import { hasActionPermission } from "@/core/permissions/permissions";
import { goodsStillInStock } from "@/modules/debit-notes/goods-in-stock";
import { getBusinessDb } from "@/core/db/business";
import { noteVoidLock } from "@/modules/documents/engine/note-edit-lock";
import { ActionLink } from "@/components/action-link";
import { keepDebitedGoodsAction } from "@/modules/debit-notes/actions";
import { DetourLink } from "@/components/detour-link";
import { PageHeader } from "@/components/page-header";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { draftNoteNeedsApprover, PURCHASE_NOTES } from "@/modules/documents/engine/invoice-notes";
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
import { UnusedMoney } from "@/modules/settlement/unused-money";
import { UsedFor } from "@/modules/settlement/used-for";

export default async function DebitNoteViewPage({ params }: {
  params: Promise<{ businessId: string; debitNoteId: string }>;
}) {
  const { businessId, debitNoteId } = await params;
  const { user, access } = await requireModule(businessId, "purchases");
  const record = getDebitNote(businessId, user.id, debitNoteId);
  if (!record) notFound();
  const { note } = record;
  const currency = note.currencyCode;
  const currencyMinorUnit = getCurrencyMinorUnit(currency);
  const inStock = access.modules.includes("inventory") ? goodsStillInStock(businessId, user.id, debitNoteId) : [];
  const canAdjust = hasActionPermission(businessId, user.id, "inventory", "create");
  const canChange = hasActionPermission(businessId, user.id, "purchases", "edit") && hasActionPermission(businessId, user.id, "purchases", "post");
  const creditPanel = getNoteCreditPanelData(businessId, user.id, "supplier", debitNoteId);

  const flowSteps: FlowStep[] = [
    ...(note.purchaseInvoiceId
      ? [{
          key: "invoice",
          label: "Purchase invoice",
          documentNumber: note.purchaseInvoiceNumber ? purchaseDocumentName({ supplierInvoiceNumber: note.supplierInvoiceNumber, internalNumber: note.purchaseInvoiceNumber }) : undefined,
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

  const facts = documentFacts(businessId, user.id, "debit-note", debitNoteId);

  const title = documentTitle(note.debitNoteNumber, "debit note");
  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Debit notes", href: `/b/${businessId}/purchases/debit-notes` },
          { label: title },
        ]}
      />
      <PageHeader
        stacked
        title={title}
        titleClassName="tabular"
        badges={<>
          {(title === note.debitNoteNumber || note.documentStatus !== "draft") && <StatusBadge status={note.documentStatus} />}
        </>}
        meta={<>
          <p className="mt-2 text-base font-medium">
            <DetourLink href={`/b/${businessId}/suppliers/${note.supplierId}`} className="hover:text-primary hover:underline transition-colors">
              {note.supplierName}
            </DetourLink>
          </p>
          <DocumentFactLine businessId={businessId} userId={user.id} kind="debit-note" id={debitNoteId} facts={facts} referenceLabel="Supplier's credit note no.">
            {`Date: ${formatDate(note.debitNoteDate)}`}
          </DocumentFactLine>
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
          voidLock={note.documentStatus === "posted" ? noteVoidLock(getBusinessDb(businessId, user.id).sqlite, PURCHASE_NOTES, { ...note, number: note.debitNoteNumber, date: note.debitNoteDate, invoiceId: note.purchaseInvoiceId ?? null }) : null}
          needsApproval={draftNoteNeedsApprover(businessId, user.id, PURCHASE_NOTES, note, record.lines)}
        />
      </PageHeader>
      {inStock.length > 0 && (
        <Callout className="no-print mb-5">
          {inStock.map(({ itemId, name, quantity, asked, canStay, adjustment }) => {
            const one = quantity === "1";
            return (
              <p key={itemId} className="flex flex-wrap gap-x-3">
                <span>{asked ? `Did the ${quantity} ${name} go back?` : `The ${quantity} ${name} ${one ? "is" : "are"} still in stock.`}</span>
                {canAdjust && <DetourLink href={adjustment} className="font-medium text-primary hover:underline">Take {one ? "it" : "them"} out</DetourLink>}
                {canStay && canChange && <ActionLink action={keepDebitedGoodsAction.bind(null, businessId, debitNoteId, itemId)} done="Debit note updated">{asked ? "No, " : ""}{one ? (asked ? "it stays" : "It stays") : asked ? "they stay" : "They stay"}</ActionLink>}
              </p>
            );
          })}
        </Callout>
      )}
      {creditPanel && <UnusedMoney businessId={businessId} side="supplier" of={{ partyId: creditPanel.partyId, currencyCode: creditPanel.currencyCode, source: { kind: creditPanel.kind, sourceId: creditPanel.sourceId } }} minorUnit={creditPanel.minorUnit} unusedMinor={creditPanel.unallocatedMinor} canUse={creditPanel.canUse} />}

      <DocumentViewLayout
        data={viewBundle.data}
        settings={viewBundle.settings}
        variant={viewBundle.variant}
        pdfUrl={viewBundle.pdfUrl}
        templatePicker={viewBundle.templatePicker}
        documentNumber={note.debitNoteNumber}
        extraTabs={attachmentsTab(businessId, user.id, access, "debit_note", debitNoteId)}
      >
        <DocumentDetails flow={flowSteps} madeBy={facts.madeBy}>
          {creditPanel && <UsedFor businessId={businessId} side="supplier" {...creditPanel} />}
          <DocumentJournalEntries businessId={businessId} userId={user.id} sources={[{ type: "debit_note", id: debitNoteId }]} />
          <DocumentHistory businessId={businessId} userId={user.id} type="debit_note" id={debitNoteId} />
        </DocumentDetails>
      </DocumentViewLayout>
    </div>
  );
}

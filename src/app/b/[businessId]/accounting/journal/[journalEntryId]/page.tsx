import { DocumentHistory } from "@/modules/history/components/document-history";
import { Fragment } from "react";
import { notFound, redirect } from "next/navigation";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { StatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import Link from "@/components/ui/link";
import { formatDate } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { JournalLinesTable } from "@/modules/accounting/components/journal-lines-table";
import { ManualJournalActions } from "@/modules/accounting/components/manual-journal-actions-menu";
import { journalSourceLabel } from "@/modules/accounting/journal-source";
import { openableLinks } from "@/modules/accounting/services/source-links";
import { getJournalEntry, isPayrollEntry, listDocumentJournals } from "@/modules/accounting/services/journal-query-service";
import { getManualJournal } from "@/modules/accounting/services/manual-journal-service";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";

/** Any ledger entry, or a journal entry made by hand (by its own id, drafts included). */
export default async function JournalEntryPage({ params }: { params: Promise<{ businessId: string; journalEntryId: string }> }) {
  const { businessId, journalEntryId } = await params;
  const { user, access } = await requireModule(businessId, "accounting");
  const currency = access.business.currency;
  const journalHref = `/b/${businessId}/accounting/journal`;
  const crumbs = (number: string) => <Breadcrumbs businessId={businessId} items={[{ label: "Journal", href: journalHref }, { label: number }]} />;

  const manual = getManualJournal(businessId, user.id, journalEntryId);
  if (manual) {
    const { journal, lines } = manual;
    const reversal = journal.document_status === "void"
      ? listDocumentJournals(businessId, user.id, [{ type: "manual_journal", id: journal.id }]).find((entry) => entry.source_type === "manual_journal_void")
      : undefined;
    return (
      <div className="page-container">
        {crumbs(journal.journal_number)}
        <PageHeader
          stacked
          title={journal.journal_number}
          titleClassName="tabular"
          badges={<StatusBadge status={journal.document_status} />}
          meta={<>
            {journal.narration && <p className="mt-2 font-medium">{journal.narration}</p>}
            <p className="mt-1 text-sm text-muted-foreground">{formatDate(journal.date)}{journal.reference ? ` · ${journal.reference}` : ""}</p>
          </>}
        >
          <ManualJournalActions businessId={businessId} journalId={journal.id} number={journal.journal_number} status={journal.document_status} variant="page" />
        </PageHeader>
        <div className="space-y-5">
          <section className="data-panel overflow-x-auto">
            <JournalLinesTable businessId={businessId} currency={currency} lines={lines.map((line) => ({ ...line, name: line.account_name }))} />
          </section>
          {reversal && (
            <p className="text-sm text-muted-foreground">
              Reversed by <Link href={`${journalHref}/${reversal.id}`} className="font-medium text-primary hover:underline">{reversal.entry_number}</Link> on {formatDate(reversal.date)}
            </p>
          )}
          <DocumentHistory businessId={businessId} userId={user.id} type="manual_journal" id={journal.id} />
          {attachmentsTab(businessId, user.id, access, "manual_journal", journal.id).map((tab) => (
            <Fragment key={tab.value}>{tab.content}</Fragment>
          ))}
        </div>
      </div>
    );
  }

  if (isPayrollEntry(businessId, user.id, journalEntryId)) await requireModule(businessId, "payroll");
  const record = getJournalEntry(businessId, user.id, journalEntryId);
  if (!record) notFound();
  const { entry, lines } = record;
  const sourceHref = openableLinks(businessId, user.id).source(entry.source_type, entry.source_id);
  // The ledger side of an entry made by hand opens the entry itself.
  if (entry.source_type === "manual_journal" && sourceHref) redirect(sourceHref);
  const source = [journalSourceLabel(entry.source_type), record.sourceNumber].filter(Boolean).join(" ");
  const balanced = record.debitMinor === record.creditMinor;
  return (
    <div className="page-container">
      {crumbs(entry.entry_number)}
      <PageHeader
        title={entry.entry_number}
        titleClassName="tabular"
        badges={<StatusBadge status="posted" />}
        meta={<p className="mt-2 text-sm text-muted-foreground">{formatDate(entry.date)} · {entry.description}</p>}
      >
        <div className="text-right text-sm">
          <p className="text-muted-foreground">Source</p>
          {sourceHref ? <Link href={sourceHref} className="font-medium text-primary hover:underline">{source}</Link> : <p className="font-medium">{source}</p>}
        </div>
      </PageHeader>
      <section className="data-panel overflow-x-auto">
        <JournalLinesTable businessId={businessId} currency={currency} lines={lines} />
      </section>
      <div className="mt-4 flex justify-end"><Badge tone={balanced ? "success" : "danger"}>{balanced ? "Balanced" : "Out of balance"}</Badge></div>
    </div>
  );
}

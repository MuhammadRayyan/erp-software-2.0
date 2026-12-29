import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { Callout } from "@/components/ui/callout";
import { requireModule } from "@/core/permissions/require-module";
import { ManualJournalForm } from "@/modules/accounting/components/manual-journal-form";
import { getManualJournal, journalEditLock, listJournalAccountOptions, manualJournalToInput } from "@/modules/accounting/services/manual-journal-service";
import { listProjectOptions } from "@/modules/projects/project-service";

export const metadata = { title: "Edit journal entry" };

export default async function EditJournalEntryPage({ params }: { params: Promise<{ businessId: string; journalEntryId: string }> }) {
  const { businessId, journalEntryId } = await params;
  const { user, access } = await requireModule(businessId, "accounting");
  const record = getManualJournal(businessId, user.id, journalEntryId);
  if (!record || record.journal.document_status === "void") notFound();
  const { journal, lines } = record;
  const editLock = journalEditLock(businessId, user.id, journal);
  // A posted entry shows what it stands on by name, also when it was made inactive since; a draft needs another account.
  const usedIds = journal.document_status === "posted" ? lines.map((line) => line.account_id) : [];
  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: "Journal", href: `/b/${businessId}/accounting/journal` },
          { label: journal.journal_number, href: `/b/${businessId}/accounting/journal/${journal.id}` },
          { label: "Edit" },
        ]}
      />
      <PageHeader title="Edit journal entry" />
      {editLock && <Callout className="mb-5">{editLock}</Callout>}
      <ManualJournalForm
        businessId={businessId}
        journalId={journal.id}
        status={journal.document_status as "draft" | "posted"}
        currency={access.business.currency}
        accounts={listJournalAccountOptions(businessId, user.id, usedIds)}
        projects={listProjectOptions(businessId, user.id, lines.map((line) => line.project_id))}
        initial={{ ...manualJournalToInput(record), version: journal.updated_at }}
      />
    </div>
  );
}

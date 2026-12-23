import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { getBusinessTodayIso } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { ManualJournalForm } from "@/modules/accounting/components/manual-journal-form";
import { emptyJournalLine } from "@/modules/accounting/manual-journal-input";
import { getManualJournal, listJournalAccountOptions, manualJournalToInput } from "@/modules/accounting/services/manual-journal-service";
import { listProjectOptions } from "@/modules/projects/project-service";

export const metadata = { title: "New journal entry" };

export default async function NewJournalEntryPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ from?: string }> }) {
  const { businessId } = await params;
  const { from } = await searchParams;
  const { user, access } = await requireModule(businessId, "accounting");
  // Duplicate: the lines and wording of another entry, dated today.
  const source = from ? getManualJournal(businessId, user.id, from) : null;
  const blank = { reference: "", narration: "", lines: [emptyJournalLine, emptyJournalLine] };
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Journal", href: `/b/${businessId}/accounting/journal` }, { label: "New journal entry" }]} />
      <PageHeader title="New journal entry" />
      <ManualJournalForm
        businessId={businessId}
        currency={access.business.currency}
        accounts={listJournalAccountOptions(businessId, user.id)}
        projects={listProjectOptions(businessId, user.id)}
        initial={{ ...(source ? manualJournalToInput(source) : blank), date: getBusinessTodayIso() }}
      />
    </div>
  );
}

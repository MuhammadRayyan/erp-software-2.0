import { notFound, redirect } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { advanceOfRepayment } from "@/modules/payroll/services/advance-service";
import { CREDIT_JOURNAL_SOURCE_TYPES, resolveCreditJournalSource } from "@/modules/settlement/party-credit-service";

/**
 * Opens the document behind a refund, credit-application or advance-repayment
 * journal. Those journals point at a record which has no page of its own.
 */
export default async function CreditJournalSourcePage({ params }: { params: Promise<{ businessId: string; sourceType: string; sourceId: string }> }) {
  const { businessId, sourceType, sourceId } = await params;
  if (/^employee_advance_repayment(_void)?$/.test(sourceType)) {
    const { user } = await requireModule(businessId, "payroll");
    const advanceId = advanceOfRepayment(businessId, user.id, decodeURIComponent(sourceId));
    if (!advanceId) notFound();
    redirect(`/b/${businessId}/payroll/advances/${advanceId}`);
  }
  if (!(CREDIT_JOURNAL_SOURCE_TYPES as readonly string[]).includes(sourceType)) notFound();
  const sales = /^(customer|receipt|sales)_/.test(sourceType);
  const { user } = await requireModule(businessId, sales ? "sales" : "purchases");
  const target = resolveCreditJournalSource(businessId, user.id, sourceType, decodeURIComponent(sourceId));
  if (!target) notFound();
  redirect(`/b/${businessId}/${target.path}`);
}

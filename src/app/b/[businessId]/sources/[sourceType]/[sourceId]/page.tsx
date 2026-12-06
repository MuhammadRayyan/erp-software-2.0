import { notFound, redirect } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { CREDIT_JOURNAL_SOURCE_TYPES, resolveCreditJournalSource } from "@/modules/settlement/party-credit-service";

/**
 * Opens the document behind a refund or credit-application journal. Those
 * journals point at a refund or allocation, which has no page of its own.
 */
export default async function CreditJournalSourcePage({ params }: { params: Promise<{ businessId: string; sourceType: string; sourceId: string }> }) {
  const { businessId, sourceType, sourceId } = await params;
  if (!(CREDIT_JOURNAL_SOURCE_TYPES as readonly string[]).includes(sourceType)) notFound();
  const sales = /^(customer|receipt|sales)_/.test(sourceType);
  const { user } = await requireModule(businessId, sales ? "sales" : "purchases");
  const target = resolveCreditJournalSource(businessId, user.id, sourceType, decodeURIComponent(sourceId));
  if (!target) notFound();
  redirect(`/b/${businessId}/${target.path}`);
}

import { requireModule } from "@/core/permissions/require-module";
import { RefundView } from "@/modules/settlement/refund-view";

export default async function CustomerRefundPage({ params, searchParams }: {
  params: Promise<{ businessId: string; refundId: string }>;
  searchParams: Promise<{ notice?: string }>;
}) {
  const { businessId, refundId } = await params;
  const { notice } = await searchParams;
  const { user, access } = await requireModule(businessId, "sales");
  return <RefundView businessId={businessId} userId={user.id} access={access} side="customer" refundId={refundId} notice={notice} />;
}

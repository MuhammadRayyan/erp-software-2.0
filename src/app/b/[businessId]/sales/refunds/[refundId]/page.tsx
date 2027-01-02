import { requireModule } from "@/core/permissions/require-module";
import { RefundView } from "@/modules/settlement/refund-view";

export default async function CustomerRefundPage({ params }: {
  params: Promise<{ businessId: string; refundId: string }>;
}) {
  const { businessId, refundId } = await params;
  const { user, access } = await requireModule(businessId, "sales");
  return <RefundView businessId={businessId} userId={user.id} access={access} side="customer" refundId={refundId} />;
}

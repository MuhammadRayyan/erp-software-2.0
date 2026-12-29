import { requireModule } from "@/core/permissions/require-module";
import { RefundView } from "@/modules/settlement/refund-view";

export default async function SupplierRefundPage({ params }: {
  params: Promise<{ businessId: string; refundId: string }>;
}) {
  const { businessId, refundId } = await params;
  const { user, access } = await requireModule(businessId, "purchases");
  return <RefundView businessId={businessId} userId={user.id} access={access} side="supplier" refundId={refundId} />;
}

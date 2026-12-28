import { requireModule } from "@/core/permissions/require-module";
import { RefundView } from "@/modules/settlement/refund-view";

export default async function SupplierRefundPage({ params, searchParams }: {
  params: Promise<{ businessId: string; refundId: string }>;
  searchParams: Promise<{ notice?: string }>;
}) {
  const { businessId, refundId } = await params;
  const { notice } = await searchParams;
  const { user, access } = await requireModule(businessId, "purchases");
  return <RefundView businessId={businessId} userId={user.id} access={access} side="supplier" refundId={refundId} notice={notice} />;
}

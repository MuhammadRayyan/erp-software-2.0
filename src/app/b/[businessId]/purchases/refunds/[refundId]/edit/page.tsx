import { RefundEditPage } from "@/modules/settlement/refund-edit-page";

export default function EditSupplierRefundPage({ params }: { params: Promise<{ businessId: string; refundId: string }> }) {
  return <RefundEditPage side="supplier" params={params} />;
}

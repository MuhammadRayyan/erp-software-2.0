import { RefundEditPage } from "@/modules/settlement/refund-edit-page";

export const metadata = { title: "Edit refund" };

export default function EditCustomerRefundPage({ params }: { params: Promise<{ businessId: string; refundId: string }> }) {
  return <RefundEditPage side="customer" params={params} />;
}

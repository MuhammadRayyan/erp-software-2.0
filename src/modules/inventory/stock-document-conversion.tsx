import { PackageCheck, Truck } from "lucide-react";
import type { Conversion } from "@/components/documents/convert-menu";
import { convertTo } from "@/modules/documents/document-words";

/** "Convert to delivery note" / "Convert to goods receipt" of an invoice, its form filled from it. */
export function stockDocumentConversion(kind: "delivery-note" | "goods-receipt", businessId: string, source: { invoiceId: string }): Conversion {
  const delivery = kind === "delivery-note";
  const Icon = delivery ? Truck : PackageCheck;
  return {
    key: kind,
    label: convertTo(delivery ? "delivery note" : "goods receipt"),
    icon: <Icon className="size-4" />,
    href: `/b/${businessId}/${delivery ? "sales/delivery-notes" : "purchases/goods-receipts"}/new?${new URLSearchParams(source)}`,
  };
}

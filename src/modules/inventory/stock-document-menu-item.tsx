"use client";

import { PackageCheck, Truck } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import Link from "@/components/ui/link";

/** "New delivery note" / "New goods receipt" in the More menu of a quote, order or invoice, filled from it. */
export function StockDocumentMenuItem({ kind, businessId, source }: {
  kind: "delivery-note" | "goods-receipt";
  businessId: string;
  source: { quoteId: string } | { orderId: string } | { invoiceId: string };
}) {
  const delivery = kind === "delivery-note";
  const Icon = delivery ? Truck : PackageCheck;
  return (
    <DropdownMenuItem permission="create" permissionModule={delivery ? "delivery-notes" : "goods-receipts"} asChild>
      <Link href={`/b/${businessId}/${delivery ? "sales/delivery-notes" : "purchases/goods-receipts"}/new?${new URLSearchParams(source)}`}>
        <Icon className="size-4" /> {delivery ? "New delivery note" : "New goods receipt"}
      </Link>
    </DropdownMenuItem>
  );
}

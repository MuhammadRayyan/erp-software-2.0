"use client";

import { DetourLink } from "@/components/detour-link";
import { ListPlus, PackageCheck, Truck } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { convertTo } from "@/modules/documents/document-words";

/** "Add delivery notes" / "Add goods receipts" in the More menu of an invoice; the page shows AddDeliveriesDialog. */
export function AddDeliveriesMenuItem({ kind, onSelect }: { kind: "delivery-note" | "goods-receipt"; onSelect: () => void }) {
  return (
    <DropdownMenuItem permission="edit" onSelect={onSelect}>
      <ListPlus className="size-4" /> {kind === "delivery-note" ? "Add delivery notes" : "Add goods receipts"}
    </DropdownMenuItem>
  );
}
AddDeliveriesMenuItem.rights = () => ({ permission: "edit" as const });

/** "Convert to delivery note" / "Convert to goods receipt" in the More menu of a quote, order or invoice, filled from it. */
export function StockDocumentMenuItem({ kind, businessId, source }: {
  kind: "delivery-note" | "goods-receipt";
  businessId: string;
  source: { quoteId: string } | { orderId: string } | { invoiceId: string };
}) {
  const delivery = kind === "delivery-note";
  const Icon = delivery ? Truck : PackageCheck;
  return (
    <DropdownMenuItem {...StockDocumentMenuItem.rights({ kind })} asChild>
      <DetourLink back="cancel" href={`/b/${businessId}/${delivery ? "sales/delivery-notes" : "purchases/goods-receipts"}/new?${new URLSearchParams(source)}`}>
        <Icon className="size-4" /> {convertTo(delivery ? "delivery note" : "goods receipt")}
      </DetourLink>
    </DropdownMenuItem>
  );
}
StockDocumentMenuItem.rights = ({ kind }: { kind: "delivery-note" | "goods-receipt" }) => ({ permission: "create" as const, permissionModule: `${kind}s` as const });

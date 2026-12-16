"use client";

import Link from "@/components/ui/link";
import { ClipboardPlus, BarChart3 } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { ListRowActions } from "@/components/list-row-actions";
import { useActionPermission } from "@/components/permissions-provider";

export function InventoryItemRowActions({
  businessId,
  itemId,
  itemName,
}: {
  businessId: string;
  itemId: string;
  itemName: string;
}) {
  const canCreate = useActionPermission("create");
  const canViewReports = useActionPermission("view", "reports");
  return (
    <ListRowActions
      placement="start"
      name={itemName}
      editHref={`/b/${businessId}/inventory/items/${itemId}/edit`}
      menuWidth="w-52"
      menu={
        canCreate || canViewReports ? (
          <>
            <DropdownMenuItem permission="create" asChild>
              <Link href={`/b/${businessId}/inventory/adjustments/new?itemId=${itemId}`}>
                <ClipboardPlus className="size-4 text-muted-foreground" /> Adjust stock
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem permission="view" permissionModule="reports" asChild>
              <Link href={`/b/${businessId}/reports/inventory-movement?itemId=${itemId}`}>
                <BarChart3 className="size-4 text-muted-foreground" /> Stock movement report
              </Link>
            </DropdownMenuItem>
          </>
        ) : undefined
      }
    />
  );
}

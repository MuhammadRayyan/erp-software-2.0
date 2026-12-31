"use client";

import { DetourLink } from "@/components/detour-link";
import Link from "@/components/ui/link";
import {
  MoreHorizontal,
  FileEdit,
  ClipboardPlus,
  BarChart3,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useActionPermission } from "@/components/permissions-provider";
import { RowActiveMenuItem } from "@/components/batch/row-active-menu-item";
import { DELETABLE_RECORDS } from "@/modules/shared/deletable-records";
import { setInventoryItemsActiveAction } from "./actions";
import { RowDeleteMenuItem, useDeleteRecords } from "@/components/batch/use-delete-records";

export function InventoryItemRowActions({
  businessId,
  itemId,
  itemName,
  active,
  inStock,
}: {
  businessId: string;
  itemId: string;
  itemName: string;
  active: boolean;
  /** Its stock can be adjusted and reported. */
  inStock: boolean;
}) {
  const canEdit = useActionPermission("edit");
  const canCreate = useActionPermission("create");
  const canViewReports = useActionPermission("view", "inventory");
  const canDelete = useActionPermission("delete");
  const { askDelete, dialog } = useDeleteRecords(businessId, "inventory_item");
  const hasLower = inStock && (canCreate || canViewReports);
  if (!canEdit && !hasLower && !canDelete) return null;
  return (
    <div className="flex items-center justify-end gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground hover:text-foreground"
            aria-label={`Actions for ${itemName}`}
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuItem permission="edit" asChild>
            <DetourLink href={`/b/${businessId}/inventory/items/${itemId}/edit`}>
              <FileEdit className="size-4 text-muted-foreground" /> Edit item
            </DetourLink>
          </DropdownMenuItem>
          {canEdit && hasLower && <DropdownMenuSeparator />}
          {inStock && <DropdownMenuItem permission="create" asChild>
            <DetourLink back="cancel" href={`/b/${businessId}/inventory/adjustments/new?itemId=${itemId}`}>
              <ClipboardPlus className="size-4 text-muted-foreground" /> Adjust stock
            </DetourLink>
          </DropdownMenuItem>}
          {inStock && <DropdownMenuItem permission="view" permissionModule="inventory" asChild>
            <Link href={`/b/${businessId}/reports/inventory-movement?itemId=${itemId}&dateFrom=`}>
              <BarChart3 className="size-4 text-muted-foreground" /> Stock movement
            </Link>
          </DropdownMenuItem>}
          {canEdit && <DropdownMenuSeparator />}
          <RowActiveMenuItem id={itemId} active={active} noun={DELETABLE_RECORDS.inventory_item.noun} setActive={(ids, next) => setInventoryItemsActiveAction(businessId, ids, next)} />
          <RowDeleteMenuItem onSelect={() => askDelete([{ id: itemId, name: itemName }])} />
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog}
    </div>
  );
}

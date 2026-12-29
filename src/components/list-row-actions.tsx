"use client";

import { DetourLink } from "@/components/detour-link";
import type { ReactNode } from "react";
import { MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { useActionPermission } from "@/components/permissions-provider";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ActionKey } from "@/core/permissions/module-access";
import { cn } from "@/lib/cn";

const ICON_BUTTON = "size-8 text-muted-foreground hover:text-foreground";

function IconTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The actions at the end of a list row: a visible Edit (pencil) and Delete
 * (red bin) and a "⋯" menu for everything else (Make default, Move, Activate /
 * Deactivate, Duplicate…). Settings lists use it through `SettingsListManager`;
 * tables and hand-built lists put it in their last cell.
 *
 * Each button shows only when its handler is given, the user has the
 * permission and the `can*` flag allows it. The menu shows only when `menu`
 * has items. Clicks here never open the row (`isRowOpenClick` skips buttons).
 */
export function ListRowActions({
  name,
  onEdit,
  editHref,
  onDelete,
  canEdit = true,
  canDelete = true,
  editPermission = "edit",
  deletePermission = "edit",
  menu,
  menuWidth = "w-44",
  reserveMenuSpace = false,
  disabled = false,
  className,
}: {
  /** The row's name, for the buttons' accessible labels ("Edit Net 30"). */
  name: string;
  onEdit?: () => void;
  /** Edit opens this page instead of calling `onEdit`. */
  editHref?: string;
  onDelete?: () => void;
  canEdit?: boolean;
  canDelete?: boolean;
  editPermission?: ActionKey | ActionKey[];
  deletePermission?: ActionKey | ActionKey[];
  /** `DropdownMenuItem`s for the "⋯" menu; leave empty for no menu. */
  menu?: ReactNode;
  menuWidth?: string;
  /** Keep the "⋯" slot empty when this row has no menu, so icons line up with rows that do. */
  reserveMenuSpace?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const editAllowed = useActionPermission(editPermission) && canEdit && Boolean(onEdit || editHref);
  const deleteAllowed = useActionPermission(deletePermission) && canDelete && Boolean(onDelete);
  if (!editAllowed && !deleteAllowed && !menu) return null;

  return (
    <div className={cn("flex shrink-0 items-center justify-end gap-0.5", className)} data-no-row-click>
      {editAllowed ? (
        <IconTip label="Edit">
          {editHref ? (
            <Button asChild variant="ghost" size="icon" disabled={disabled} className={ICON_BUTTON}>
              <DetourLink href={editHref} aria-label={`Edit ${name}`}>
                <Pencil className="size-4" />
              </DetourLink>
            </Button>
          ) : (
            <Button type="button" variant="ghost" size="icon" disabled={disabled} className={ICON_BUTTON} aria-label={`Edit ${name}`} onClick={onEdit}>
              <Pencil className="size-4" />
            </Button>
          )}
        </IconTip>
      ) : null}
      {deleteAllowed ? (
        <IconTip label="Delete">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={disabled}
            className={cn(ICON_BUTTON, "text-danger hover:bg-danger/10 hover:text-danger")}
            aria-label={`Delete ${name}`}
            onClick={onDelete}
          >
            <Trash2 className="size-4" />
          </Button>
        </IconTip>
      ) : null}
      {menu ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" disabled={disabled} className={ICON_BUTTON} aria-label={`Actions for ${name}`}>
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className={menuWidth}>
            {menu}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : reserveMenuSpace ? (
        <span className="size-8" aria-hidden="true" />
      ) : null}
    </div>
  );
}

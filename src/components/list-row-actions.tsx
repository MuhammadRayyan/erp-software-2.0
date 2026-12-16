"use client";

import type { ReactNode } from "react";
import { MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import Link from "@/components/ui/link";
import { useActionPermission } from "@/components/permissions-provider";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ActionKey } from "@/core/permissions/module-access";
import { cn } from "@/lib/cn";

const ICON_BUTTON = "size-8 text-muted-foreground hover:text-foreground";
/** Inside data-table rows, where every density must fit (still above the 24px target minimum). */
const ICON_BUTTON_ROW = "size-7 text-muted-foreground hover:text-foreground";

function IconTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The actions of a list row: a visible Edit (pencil) and Delete
 * (red bin) and a "⋯" menu for everything else (Make default, Move, Activate /
 * Deactivate, Clone…). Settings lists use it through `SettingsListManager`
 * and put it in their last cell; data-table lists use `placement="start"`,
 * the cell right after the tick box.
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
  placement = "end",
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
  /**
   * "start": the first cell of a data table (after the tick box), so the
   * buttons stay next to the record's number on wide screens and on phones.
   * "end": the last cell, as settings lists use it.
   */
  placement?: "start" | "end";
  className?: string;
}) {
  const editPermitted = useActionPermission(editPermission);
  const editAllowed = editPermitted && canEdit && Boolean(onEdit || editHref);
  const deleteAllowed = useActionPermission(deletePermission) && canDelete && Boolean(onDelete);
  if (!editAllowed && !deleteAllowed && !menu) return null;
  const atStart = placement === "start";
  const iconButton = atStart ? ICON_BUTTON_ROW : ICON_BUTTON;

  return (
    <div className={cn("flex shrink-0 items-center gap-0.5", atStart ? "justify-start" : "justify-end", className)} data-no-row-click>
      {editAllowed ? (
        <IconTip label="Edit">
          {editHref ? (
            <Button asChild variant="ghost" size="icon" disabled={disabled} className={iconButton}>
              <Link href={editHref} aria-label={`Edit ${name}`}>
                <Pencil className="size-4" />
              </Link>
            </Button>
          ) : (
            <Button type="button" variant="ghost" size="icon" disabled={disabled} className={iconButton} aria-label={`Edit ${name}`} onClick={onEdit}>
              <Pencil className="size-4" />
            </Button>
          )}
        </IconTip>
      ) : atStart && editPermitted && Boolean(onEdit || editHref) ? (
        // Locked rows (void, paid, submitted e-invoice…) keep the pencil's slot so "⋯" lines up.
        <span className="size-7" aria-hidden="true" />
      ) : null}
      {deleteAllowed ? (
        <IconTip label="Delete">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={disabled}
            className={cn(iconButton, "text-danger hover:bg-danger/10 hover:text-danger")}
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
            <Button variant="ghost" size="icon" disabled={disabled} className={iconButton} aria-label={`Actions for ${name}`}>
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align={atStart ? "start" : "end"} className={menuWidth}>
            {menu}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : reserveMenuSpace ? (
        <span className={atStart ? "size-7" : "size-8"} aria-hidden="true" />
      ) : null}
    </div>
  );
}

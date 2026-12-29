"use client";

import { useState } from "react";
import { CheckSquare, ChevronUp, Download, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";

export interface BatchActionBarProps {
  selectedCount: number;
  totalCount: number;
  onClearSelection: () => void;
  onSelectAll?: () => void;
  onExportSelected?: () => void;
  onDeleteSelected?: () => void;
  isDeleting?: boolean;
  deleteLabel?: string;
  children?: React.ReactNode;
}

/**
 * What can be done with the ticked rows, over the bottom of the page. Where the
 * buttons don't fit beside each other (below 1024 px) they are behind "Actions".
 * It leaves room under the list, so the last rows can be scrolled above it.
 */
export function BatchActionBar({
  selectedCount,
  totalCount,
  onClearSelection,
  onSelectAll,
  onExportSelected,
  onDeleteSelected,
  isDeleting = false,
  deleteLabel = "Delete selected",
  children,
}: BatchActionBarProps) {
  const [open, setOpen] = useState(false);
  if (selectedCount === 0) return null;

  return (
    <>
      <div className="h-16" aria-hidden="true" />
      <div data-toast-clear="" className="erp-rise-in fixed inset-x-3 bottom-4 z-40 lg:inset-x-auto lg:bottom-6 lg:left-1/2 lg:-translate-x-1/2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border-strong bg-surface/95 px-3 py-2.5 shadow-2xl backdrop-blur-md lg:flex-nowrap lg:px-4">
          <div className="flex items-center gap-2 whitespace-nowrap lg:border-r lg:border-border lg:pr-3">
            <CheckSquare className="size-4 text-primary" aria-hidden="true" />
            <span className="text-xs font-semibold">{selectedCount} selected</span>
            {onSelectAll && selectedCount < totalCount && (
              <button type="button" onClick={onSelectAll} className="text-xs font-medium text-primary hover:underline">
                Select all
              </button>
            )}
          </div>

          <Button type="button" variant="secondary" size="sm" className="ml-auto lg:hidden" aria-expanded={open} onClick={() => setOpen(!open)}>
            Actions <ChevronUp className={cn("size-3.5 transition-transform", open && "rotate-180")} aria-hidden="true" />
          </Button>

          <div className={cn("-order-1 w-full flex-col gap-1.5 max-lg:[&>button]:w-full max-lg:[&>button]:justify-start lg:order-none lg:flex lg:w-auto lg:flex-row lg:items-center", open ? "flex" : "hidden")}>
            {onExportSelected && (
              <Button permission="export" type="button" variant="secondary" size="sm" onClick={onExportSelected} className="h-8 gap-1.5 text-xs">
                <Download className="size-3.5" /> Export CSV
              </Button>
            )}

            {children}

            {onDeleteSelected && (
              <Button type="button" variant="danger" size="sm" onClick={onDeleteSelected} disabled={isDeleting} className="h-8 gap-1.5 text-xs">
                <Trash2 className="size-3.5" /> {deleteLabel}
              </Button>
            )}
          </div>

          <Button type="button" variant="ghost" size="icon" onClick={onClearSelection} className="size-7 shrink-0 text-muted-foreground hover:text-foreground" aria-label="Clear selection" title="Clear selection">
            <X className="size-3.5" />
          </Button>
        </div>
      </div>
    </>
  );
}

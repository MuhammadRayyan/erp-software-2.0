"use client";

import { CheckSquare, Download, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";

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
  if (selectedCount === 0) return null;

  return (
    // Sticky inside the list's own column, so it centres on the content area
    // (not the window, which would put it off-centre beside the sidebar).
    <div className="pointer-events-none sticky bottom-6 z-40 mt-3 flex justify-center erp-rise-in">
      <div className="pointer-events-auto flex max-w-full flex-wrap items-center gap-3 rounded-xl border border-border-strong bg-surface/95 px-4 py-2.5 shadow-2xl backdrop-blur-md">
        <div className="flex items-center gap-2 border-r border-border pr-3">
          <CheckSquare className="size-4 text-primary" />
          <span className="text-xs font-semibold">
            {selectedCount} <span className="font-normal text-muted-foreground">of {totalCount} selected</span>
          </span>
          {onSelectAll && selectedCount < totalCount && (
            <button
              type="button"
              onClick={onSelectAll}
              className="text-xs font-medium text-primary hover:underline"
            >
              Select all
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {onExportSelected && (
            <Button
              permission="export"
              type="button"
              variant="secondary"
              size="sm"
              onClick={onExportSelected}
              className="h-8 gap-1.5 text-xs"
            >
              <Download className="size-3.5" /> Export CSV
            </Button>
          )}

          {children}

          {onDeleteSelected && (
            <Button
              type="button"
              variant="danger"
              size="sm"
              onClick={onDeleteSelected}
              disabled={isDeleting}
              className="h-8 gap-1.5 text-xs"
            >
              <Trash2 className="size-3.5" /> {deleteLabel}
            </Button>
          )}
        </div>

        <div className="border-l border-border pl-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onClearSelection}
            className="size-7 text-muted-foreground hover:text-foreground"
            aria-label="Clear selection"
            title="Clear selection"
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
}

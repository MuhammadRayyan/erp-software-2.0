"use client";

import React, { memo, useMemo, useState } from "react";
import { m } from "motion/react";
import type { UseFormRegister } from "react-hook-form";
import { useWatch } from "react-hook-form";
import { cn } from "@/lib/cn";
import {
  computeDocumentTotals,
  previewDocumentLine,
  type DocumentLinePreview,
  type DocumentLineTaxOption,
} from "../document-calculations";
import type {
  DocumentGridColumnDef,
  DocumentGridCellContext,
} from "./document-grid-types";

export interface DocumentGridRowProps<TLine = any> {
  index: number;
  fieldId: string;
  isLastRow: boolean;
  isFirstRow: boolean;
  columns: DocumentGridColumnDef<TLine>[];
  register: UseFormRegister<any>;
  control?: any;
  errors?: any;
  taxCodes?: DocumentLineTaxOption[];
  minorUnit: number;
  currencyCode: string;
  amountsIncludeTax: boolean;
  fallbackLine?: TLine;
  fallbackPreview?: DocumentLinePreview;
  handleKeyDown: (e: React.KeyboardEvent, colId: string) => void;
  duplicateLine?: (index: number) => void;
  removeLine: (index: number) => void;
  moveLineUp?: (index: number) => void;
  moveLineDown?: (index: number) => void;
  virtualIndex?: number;
  measureRef?: (node: HTMLTableRowElement | null) => void;
  /** Slide to the new position when the line's index changes (off when virtualized). */
  animateLayout?: boolean;
  /** Fade in on mount (lines added after the table first rendered). */
  animateEnter?: boolean;
}

// Carbon's "productive standard" curve, which it assigns to sorting table rows.
const ROW_MOVE = { duration: 0.18, ease: [0.2, 0, 0.38, 0.9] as const };
const ROW_TRANSITION = { layout: ROW_MOVE, opacity: { duration: 0.16, ease: "easeOut" as const } };

function DocumentGridRowInner<TLine = any>({
  index,
  fieldId,
  isLastRow,
  isFirstRow,
  columns,
  register,
  control,
  errors,
  taxCodes = [],
  minorUnit,
  currencyCode,
  amountsIncludeTax,
  fallbackLine,
  fallbackPreview,
  handleKeyDown,
  duplicateLine,
  removeLine,
  moveLineUp,
  moveLineDown,
  virtualIndex,
  measureRef,
  animateLayout = false,
  animateEnter = false,
}: DocumentGridRowProps<TLine>) {
  // Bumped on Move up/down so the moved line gets a brief tint the eye can follow.
  const [moveCount, setMoveCount] = useState(0);
  const handleMoveUp = moveLineUp && ((i: number) => { moveLineUp(i); setMoveCount((n) => n + 1); });
  const handleMoveDown = moveLineDown && ((i: number) => { moveLineDown(i); setMoveCount((n) => n + 1); });

  // Row-level subscription: only this row re-renders when its own fields or tax mode change!
  const watchedLine = useWatch({
    control,
    name: `lines.${index}` as any,
  });
  const watchedAmountsIncludeTax = useWatch({
    control,
    name: "amountsIncludeTax" as any,
  });

  const effectiveAmountsIncludeTax = Boolean(
    control && watchedAmountsIncludeTax !== undefined
      ? watchedAmountsIncludeTax
      : amountsIncludeTax
  );

  const line = useMemo((): TLine => {
    return (watchedLine ?? fallbackLine ?? {}) as TLine;
  }, [watchedLine, fallbackLine]);

  // VAT is allocated per category across the whole document (calculation version 2),
  // so a row's VAT depends on the other rows; take it from the document totals.
  const watchedLines = useWatch({ control, name: "lines" as any }) as any[] | undefined;
  const calculationVersion = (useWatch({ control, name: "calculationVersion" as any }) as unknown as number | undefined) ?? 2;
  const calculatedPreview = useMemo(() => {
    if (control && Array.isArray(watchedLines) && watchedLines.length > index) {
      return computeDocumentTotals(watchedLines, taxCodes, minorUnit, effectiveAmountsIncludeTax, calculationVersion).previews[index];
    }
    return previewDocumentLine(line as any, taxCodes, minorUnit, effectiveAmountsIncludeTax);
  }, [control, watchedLines, calculationVersion, index, line, taxCodes, minorUnit, effectiveAmountsIncludeTax]);

  const preview = control ? calculatedPreview : (fallbackPreview ?? calculatedPreview);

  const cellContext: DocumentGridCellContext<TLine> = {
    index,
    line,
    fieldId,
    isLastRow,
    isFirstRow,
    preview,
    register,
    control,
    errors,
    handleKeyDown,
    currencyCode,
    minorUnit,
    amountsIncludeTax: effectiveAmountsIncludeTax,
    duplicateLine,
    removeLine,
    moveLineUp: handleMoveUp,
    moveLineDown: handleMoveDown,
  };

  return (
    <m.tr
      ref={measureRef}
      data-index={virtualIndex}
      data-line-index={index}
      data-flash={moveCount === 0 ? undefined : moveCount % 2 ? "a" : "b"}
      className="group transition-colors hover:bg-surface-muted/30"
      layout={animateLayout ? "position" : false}
      layoutDependency={index}
      initial={animateEnter ? { opacity: 0 } : false}
      animate={{ opacity: 1 }}
      transition={ROW_TRANSITION}
    >
      {columns.map((col) => {
        const widthStyle: React.CSSProperties = {
          width: typeof col.width === "number" ? `${col.width}px` : col.width,
        };

        return (
          <td
            key={col.id}
            data-col-id={col.id}
            style={widthStyle}
            className={cn(
              "p-1.5 text-xs align-top transition-colors border-b border-border/50 min-w-0 overflow-hidden",
              col.align === "right" && "text-right",
              col.align === "center" && "text-center",
              col.cellClassName
            )}
          >
            {col.renderCell(cellContext)}
          </td>
        );
      })}
    </m.tr>
  );
}

function areRowPropsEqual(
  prevProps: DocumentGridRowProps<any>,
  nextProps: DocumentGridRowProps<any>
): boolean {
  if (prevProps.index !== nextProps.index) return false;
  if (prevProps.fieldId !== nextProps.fieldId) return false;
  if (prevProps.isLastRow !== nextProps.isLastRow) return false;
  if (prevProps.isFirstRow !== nextProps.isFirstRow) return false;
  if (prevProps.columns !== nextProps.columns) return false;
  if (prevProps.amountsIncludeTax !== nextProps.amountsIncludeTax) return false;
  if (prevProps.minorUnit !== nextProps.minorUnit) return false;
  if (prevProps.currencyCode !== nextProps.currencyCode) return false;
  if (prevProps.taxCodes !== nextProps.taxCodes) return false;
  if (prevProps.animateLayout !== nextProps.animateLayout) return false;

  const prevError = (prevProps.errors?.lines as any)?.[prevProps.index];
  const nextError = (nextProps.errors?.lines as any)?.[nextProps.index];
  if (prevError !== nextError) return false;

  if (!nextProps.control) {
    if (prevProps.fallbackLine !== nextProps.fallbackLine) return false;
    if (prevProps.fallbackPreview !== nextProps.fallbackPreview) return false;
  }

  return true;
}

export const DocumentGridRow = memo(DocumentGridRowInner, areRowPropsEqual) as typeof DocumentGridRowInner;

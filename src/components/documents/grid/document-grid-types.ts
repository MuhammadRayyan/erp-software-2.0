import type { HTMLAttributes, ReactNode } from "react";
import type { UseFormRegister } from "react-hook-form";
import type { DocumentLinePreview } from "../document-calculations";

type ColumnPinnedPosition = "left" | "right";
type ColumnAlignment = "left" | "center" | "right";

export interface DocumentGridCellContext<TLine = any> {
  index: number;
  line: TLine;
  fieldId: string;
  isLastRow: boolean;
  isFirstRow: boolean;
  preview?: DocumentLinePreview;
  register: UseFormRegister<any>;
  control?: any;
  errors?: any;
  handleKeyDown: (e: React.KeyboardEvent, colId: string) => void;
  currencyCode: string;
  minorUnit: number;
  amountsIncludeTax: boolean;
  duplicateLine?: (index: number) => void;
  removeLine: (index: number) => void;
  moveLineUp?: (index: number) => void;
  moveLineDown?: (index: number) => void;
  /** For the cell the line is dragged by; absent when it cannot be dragged. */
  gripProps?: HTMLAttributes<HTMLElement>;
}

export interface DocumentGridColumnDef<TLine = any> {
  id: string;
  header: ReactNode | (() => ReactNode);
  /**
   * Preferred width in px. It is also the column's minimum: the grid never
   * squeezes a column below it. When the columns don't fit, the grid scrolls
   * sideways instead of hiding or clipping content.
   */
  width?: number;
  /** Takes the space left over (e.g. Description). `width` is then its minimum. */
  flex?: boolean;
  /** Lets the user drag the header edge to widen or narrow it (remembered per browser). */
  resizable?: boolean;
  pinned?: ColumnPinnedPosition;
  align?: ColumnAlignment;
  className?: string;
  headerClassName?: string;
  cellClassName?: string;
  isVisible?: boolean;
  isEditable?: boolean;
  renderCell: (context: DocumentGridCellContext<TLine>) => ReactNode;
}

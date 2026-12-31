"use client";

import { DOCUMENT_WORDS } from "@/modules/documents/document-words";
import { Held, holds } from "@/components/documents/held-fields";
import type { HeldField } from "@/modules/documents/engine/invoice-edit-lock";
import React, { useState, useMemo, useCallback, useEffect } from "react";
import { Controller, useWatch, type UseFormRegister, type FieldErrors } from "react-hook-form";
import { ArrowDown, ArrowUp, Copy, GripVertical, MoreHorizontal, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { formatMoney } from "@/core/format";
import Decimal from "decimal.js";
import { typedLinePartText } from "@/modules/documents/line-part";
import { itemLineText } from "@/modules/inventory/item-line-text";
import { projectOptions } from "@/modules/projects/project-options";
import { currencyDecimalsError, itemPriceInput, minorToCurrencyInput } from "@/modules/currency/conversion";
import { cn } from "@/lib/cn";
import { lineTaxCodeIds, type DocumentLinePreview, type DocumentLineTaxOption } from "./document-calculations";
import { SearchableItemSelect } from "./searchable-item-select";
import { DocumentGrid } from "./grid/document-grid";
import { LineDescriptionField } from "./line-description-field";
import type { DocumentGridColumnDef } from "./grid/document-grid-types";

/** The line discount's kind, picked in the narrow cell before its value. */
const LINE_DISCOUNT_OPTIONS = [
  { value: "none", label: "—" },
  { value: "percentage", label: "%" },
  { value: "fixed", label: "Fix" },
];
import type { CustomFieldInputDefinition } from "@/modules/custom-fields/custom-field-inputs";

export interface DocumentLineItemOption {
  id: string;
  name: string;
  description?: string | null;
  sku?: string | null;
  salesPriceMinor?: number | null;
  purchasePriceMinor?: number | null;
  salesAccountId?: string;
  /** The inventory account, or for a service its cost of sales. */
  purchaseAccountId?: string;
}

interface DocumentLineAccountOption {
  id: string;
  name: string;
  /** Listed under this heading. */
  group?: string;
}

interface DocumentLineProjectOption {
  id: string;
  name: string;
  code?: string;
  customerId?: string | null;
  /** Whose it is, for a project of another customer. */
  note?: string;
}

export function resolvePastedTSVRow({
  rowCells,
  startColId,
  items,
  minorUnit,
  itemRate = "1",
  accountFieldName,
  isPurchase,
}: {
  rowCells: string[];
  startColId: string;
  items?: DocumentLineItemOption[];
  minorUnit: number;
  /** Base currency for one unit of the document's: item prices are converted with it. */
  itemRate?: string;
  accountFieldName?: "salesAccountId" | "expenseAccountId";
  isPurchase: boolean;
}) {
  const unquote = (val: string): string => {
    let trimmed = val.trim();
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
      trimmed = trimmed.slice(1, -1).replace(/""/g, '"');
    }
    return trimmed;
  };

  let itemVal = "";
  let descVal = "";
  let qtyVal = "1";
  let priceVal = "0.00";
  let discType: "none" | "percentage" | "fixed" = "none";
  let discVal = "0";

  if (startColId === "quantity") {
    qtyVal = unquote(rowCells[0] || "").replace(/[^0-9.]/g, "") || "1";
    priceVal = unquote(rowCells[1] || "").replace(/[^0-9.]/g, "") || "0.00";
    if (rowCells[2]) {
      const rawDisc = unquote(rowCells[2]);
      if (rawDisc.includes("%")) {
        discType = "percentage";
        discVal = rawDisc.replace(/[^0-9.]/g, "") || "0";
      } else if (rawDisc && rawDisc !== "0") {
        discType = "fixed";
        discVal = rawDisc.replace(/[^0-9.]/g, "") || "0";
      }
    }
  } else if (startColId === "unitPrice") {
    priceVal = unquote(rowCells[0] || "").replace(/[^0-9.]/g, "") || "0.00";
    if (rowCells[1]) {
      const rawDisc = unquote(rowCells[1]);
      if (rawDisc.includes("%")) {
        discType = "percentage";
        discVal = rawDisc.replace(/[^0-9.]/g, "") || "0";
      } else if (rawDisc && rawDisc !== "0") {
        discType = "fixed";
        discVal = rawDisc.replace(/[^0-9.]/g, "") || "0";
      }
    }
  } else {
    // item or description
    if (rowCells.length >= 5) {
      itemVal = unquote(rowCells[0] || "");
      descVal = unquote(rowCells[1] || "");
      qtyVal = unquote(rowCells[2] || "").replace(/[^0-9.]/g, "") || "1";
      priceVal = unquote(rowCells[3] || "").replace(/[^0-9.]/g, "") || "0.00";
      const rawDisc = unquote(rowCells[4] || "");
      if (rawDisc.includes("%")) {
        discType = "percentage";
        discVal = rawDisc.replace(/[^0-9.]/g, "") || "0";
      } else if (rawDisc && rawDisc !== "0") {
        discType = "fixed";
        discVal = rawDisc.replace(/[^0-9.]/g, "") || "0";
      }
    } else if (rowCells.length === 4) {
      itemVal = unquote(rowCells[0] || "");
      descVal = unquote(rowCells[1] || "");
      qtyVal = unquote(rowCells[2] || "").replace(/[^0-9.]/g, "") || "1";
      priceVal = unquote(rowCells[3] || "").replace(/[^0-9.]/g, "") || "0.00";
    } else if (rowCells.length === 3) {
      descVal = unquote(rowCells[0] || "");
      qtyVal = unquote(rowCells[1] || "").replace(/[^0-9.]/g, "") || "1";
      priceVal = unquote(rowCells[2] || "").replace(/[^0-9.]/g, "") || "0.00";
    } else if (rowCells.length === 2) {
      descVal = unquote(rowCells[0] || "");
      priceVal = unquote(rowCells[1] || "").replace(/[^0-9.]/g, "") || "0.00";
    } else {
      descVal = unquote(rowCells[0] || "");
    }
  }

  const matchedItem = items?.find(
    (i) =>
      (itemVal &&
        (i.sku?.toLowerCase() === itemVal.toLowerCase() ||
          i.name.toLowerCase() === itemVal.toLowerCase())) ||
      (descVal &&
        (i.sku?.toLowerCase() === descVal.toLowerCase() ||
          i.name.toLowerCase() === descVal.toLowerCase()))
  );

  const resolvedItemId = matchedItem ? matchedItem.id : (items?.find((i) => i.id === itemVal)?.id ?? "");
  const matchedDescBySkuOnly =
    !itemVal &&
    Boolean(descVal) &&
    Boolean(matchedItem?.sku) &&
    matchedItem!.sku!.toLowerCase() === descVal.toLowerCase();
  const resolvedDesc = matchedDescBySkuOnly
    ? itemLineText(matchedItem!)
    : descVal || (matchedItem ? itemLineText(matchedItem) : "");

  const isPurchaseAccount = isPurchase;
  const itemPriceMinor = isPurchaseAccount
    ? matchedItem?.purchasePriceMinor ?? matchedItem?.salesPriceMinor ?? null
    : matchedItem?.salesPriceMinor ?? matchedItem?.purchasePriceMinor ?? null;

  const resolvedPrice =
    priceVal !== "0.00" && priceVal !== ""
      ? priceVal
      : itemPriceMinor != null
      ? itemPriceInput(itemPriceMinor, minorUnit, itemRate)
      : minorToCurrencyInput(0, minorUnit);

  const resolvedItemAccountId = isPurchaseAccount
    ? matchedItem?.purchaseAccountId || matchedItem?.salesAccountId || ""
    : matchedItem?.salesAccountId || matchedItem?.purchaseAccountId || "";

  const lineData: Record<string, any> = {
    itemId: resolvedItemId,
    description: resolvedDesc,
    quantity: qtyVal || "1",
    unitPrice: resolvedPrice,
    discountType: discType,
    discountValue: discVal,
  };

  if (resolvedItemAccountId && accountFieldName) {
    lineData[accountFieldName] = resolvedItemAccountId;
  }

  return {
    resolvedItemId,
    resolvedDesc,
    qtyVal: qtyVal || "1",
    resolvedPrice,
    discType,
    discVal,
    resolvedItemAccountId,
    lineData,
  };
}

/** Quantity × price of a line without VAT or discount, in minor units (0 while either is not a number). */
export function plainAmountMinor(quantity: unknown, price: unknown, minorUnit: number): number {
  const amount = Number(quantity) * Number(price);
  return Number.isFinite(amount) ? new Decimal(String(quantity || 0)).times(String(price || 0)).times(10 ** minorUnit).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber() : 0;
}

/**
 * The optional columns the lines need shown: a line discount, a line project,
 * lines with different tax codes, or a sales account that is not the default.
 * An item posts to its own account, so its line never asks for the column.
 */
export function columnsTheLinesNeed(lines: any[] | null | undefined, defaultSalesAccountId?: string) {
  return {
    accounts: defaultSalesAccountId !== undefined && (lines ?? []).some((l) => l && !l.itemId && (!l.salesAccountId || l.salesAccountId !== defaultSalesAccountId)),
    discounts: (lines ?? []).some((l) => l?.discountType && l?.discountType !== "none"),
    projects: (lines ?? []).some((l) => Boolean(l?.projectId)),
    lineTaxCodes: lineTaxCodeIds(lines).length > 1,
  };
}

/** "Unit price incl. VAT" while "Prices include VAT" is ticked. */
function PriceHeading({ control }: { control: any }) {
  return useWatch({ control, name: "amountsIncludeTax" }) ? <span className="block leading-tight whitespace-normal">{DOCUMENT_WORDS.unitPriceInclVat}</span> : DOCUMENT_WORDS.unitPrice;
}

/**
 * Shows a column once the lines come to need it (a restored draft, a pasted
 * discount, lines whose tax codes differ). Only on that change: a column the
 * user hides afterwards stays hidden.
 */
function LineColumnsAutoReveal({
  control,
  defaultSalesAccountId,
  accountRefused,
  onShowAccountsChange,
  onShowDiscountsChange,
  onShowLineProjectsChange,
  onShowLineTaxCodesChange,
}: {
  control: any;
  defaultSalesAccountId?: string;
  /** A line's account was refused on saving: the message stands in its cell. */
  accountRefused: boolean;
  onShowAccountsChange?: (show: boolean) => void;
  onShowDiscountsChange?: (show: boolean) => void;
  onShowLineProjectsChange?: (show: boolean) => void;
  onShowLineTaxCodesChange?: (show: boolean) => void;
}) {
  const lines = useWatch({ control, name: "lines" }) as any[] | undefined;
  const needs = columnsTheLinesNeed(lines, defaultSalesAccountId);
  useEffect(() => {
    if (needs.accounts || accountRefused) onShowAccountsChange?.(true);
  }, [needs.accounts, accountRefused, onShowAccountsChange]);
  useEffect(() => {
    if (needs.discounts) onShowDiscountsChange?.(true);
  }, [needs.discounts, onShowDiscountsChange]);
  useEffect(() => {
    if (needs.projects) onShowLineProjectsChange?.(true);
  }, [needs.projects, onShowLineProjectsChange]);
  useEffect(() => {
    if (needs.lineTaxCodes) onShowLineTaxCodesChange?.(true);
  }, [needs.lineTaxCodes, onShowLineTaxCodesChange]);
  return null;
}

/**
 * Which optional columns the line table shows. Discount and Project start shown
 * when a line uses them; Tax code starts as `lineTaxCodes` (default shown), and
 * shown anyway when the lines' tax codes differ. Account is a choice only on
 * sales documents (`defaultSalesAccountId` given), where it starts hidden while
 * every line posts to the default.
 */
export function useDocumentColumnVisibility(initial?: {
  lineNumber?: boolean;
  description?: boolean;
  discounts?: boolean;
  projects?: boolean;
  lineTaxCodes?: boolean;
  defaultSalesAccountId?: string;
  lines?: any[];
}) {
  const defaultSalesAccountId = initial?.defaultSalesAccountId;
  const [showLineNumber, setShowLineNumber] = useState(initial?.lineNumber ?? true);
  const [showDescription, setShowDescription] = useState(initial?.description ?? true);
  const [initialNeeds] = useState(() => columnsTheLinesNeed(initial?.lines, defaultSalesAccountId));
  const [showAccounts, setShowAccounts] = useState(initialNeeds.accounts);
  const accounts = defaultSalesAccountId === undefined ? {} : { showAccounts, onShowAccountsChange: setShowAccounts };
  const [showDiscounts, setShowDiscounts] = useState(() => initial?.discounts ?? initialNeeds.discounts);
  const [showLineProjects, setShowLineProjects] = useState(() => initial?.projects ?? initialNeeds.projects);
  const [showLineTaxCodes, setShowLineTaxCodes] = useState(() => (initial?.lineTaxCodes ?? true) || initialNeeds.lineTaxCodes);

  return {
    showLineNumber,
    setShowLineNumber,
    showDescription,
    setShowDescription,
    showDiscounts,
    setShowDiscounts,
    showLineProjects,
    setShowLineProjects,
    showLineTaxCodes,
    setShowLineTaxCodes,
    tableProps: {
      ...accounts,
      defaultSalesAccountId,
      showLineNumber,
      onShowLineNumberChange: setShowLineNumber,
      showDescription,
      onShowDescriptionChange: setShowDescription,
      showDiscounts,
      onShowDiscountsChange: setShowDiscounts,
      showLineProjects,
      onShowLineProjectsChange: setShowLineProjects,
      showLineTaxCodes,
      onShowLineTaxCodesChange: setShowLineTaxCodes,
    },
    togglesProps: {
      ...accounts,
      showLineNumber,
      onShowLineNumberChange: setShowLineNumber,
      showDescription,
      onShowDescriptionChange: setShowDescription,
      showDiscounts,
      onShowDiscountsChange: setShowDiscounts,
      showLineProjects,
      onShowLineProjectsChange: setShowLineProjects,
      showLineTaxCodes,
      onShowLineTaxCodesChange: setShowLineTaxCodes,
    },
  };
}

export interface DocumentLineTableProps {
  // Form control
  register: UseFormRegister<any>;
  control?: any;
  setValue: any;
  errors?: FieldErrors<any>;
  fields: { id: string }[];
  lines?: any[];
  onAppend: (initialValues?: any) => void;
  onRemove: (index: number) => void;
  onDuplicate?: (index: number) => void;
  onMove?: (from: number, to: number) => void;
  onPasteTSV?: (tsvRows: string[][], startRow: number, startColId: string) => void;

  // Options
  items?: DocumentLineItemOption[];
  onItemSelect?: (index: number, itemId: string) => void;
  /** Omitted (with `accountFieldName`) for quotes and orders, whose lines carry no ledger account. */
  accounts?: DocumentLineAccountOption[];
  accountFieldName?: "salesAccountId" | "expenseAccountId";
  /** Which item price a pasted line uses; defaults from `accountFieldName`. */
  direction?: "sales" | "purchases";
  accountColumnLabel?: string;
  accountAriaLabel?: string;
  accountPlaceholder?: string;
  taxCodes?: DocumentLineTaxOption[];
  projects?: DocumentLineProjectOption[];

  // Currency & Previews
  currencyCode: string;
  minorUnit: number;
  /** Base currency for one unit of the document's ("1" in the base currency): pasted lines take their item's price with it. */
  itemRate?: string;
  previews?: DocumentLinePreview[];
  amountsIncludeTax?: boolean;
  lineCustomFields?: CustomFieldInputDefinition[];

  /**
   * Documents without VAT and discounts (delivery notes, goods receipts): one
   * price per line in `field`, and quantity × price as the amount. Their
   * price columns show only while `shown`.
   */
  plainPrice?: { field: "unitPrice" | "unitCost"; label: string; shown: boolean };

  // Column toggles (controlled optional)
  showLineNumber?: boolean;
  onShowLineNumberChange?: (show: boolean) => void;
  showDescription?: boolean;
  onShowDescriptionChange?: (show: boolean) => void;
  /** Left out where the account always shows (purchases). */
  showAccounts?: boolean;
  onShowAccountsChange?: (show: boolean) => void;
  defaultSalesAccountId?: string;
  showDiscounts?: boolean;
  onShowDiscountsChange?: (show: boolean) => void;
  showLineProjects?: boolean;
  onShowLineProjectsChange?: (show: boolean) => void;
  showLineTaxCodes?: boolean;
  onShowLineTaxCodesChange?: (show: boolean) => void;

  /** Groups of fields that can't be changed on this document: their cells are grey (`EditLock`). */
  held?: readonly HeldField[];

  // Initial column toggles (uncontrolled)
  initialShowLineNumber?: boolean;
  initialShowDescription?: boolean;
  initialShowDiscounts?: boolean;
  initialShowProjects?: boolean;
  initialShowLineTaxCodes?: boolean;

  // Totals panel & toggles integration
}

export function DocumentLineTable({
  register,
  control,
  setValue,
  errors,
  fields,
  lines,
  onAppend,
  onRemove,
  onDuplicate,
  onMove,
  onPasteTSV,
  items,
  onItemSelect,
  accounts = [],
  accountFieldName,
  direction,
  accountColumnLabel = "Account",
  accountAriaLabel,
  accountPlaceholder,
  taxCodes = [],
  showLineTaxCodes: controlledShowLineTaxCodes,
  onShowLineTaxCodesChange,
  initialShowLineTaxCodes,
  projects,
  currencyCode,
  minorUnit,
  itemRate,
  previews = [],
  amountsIncludeTax = false,
  lineCustomFields = [],
  plainPrice,
  held,
  showLineNumber: controlledShowLineNumber,
  showDescription: controlledShowDescription,
  showAccounts = true,
  onShowAccountsChange,
  defaultSalesAccountId,
  showDiscounts: controlledShowDiscounts,
  onShowDiscountsChange,
  showLineProjects: controlledShowLineProjects,
  onShowLineProjectsChange,
  initialShowLineNumber = true,
  initialShowDescription = true,
  initialShowDiscounts,
  initialShowProjects,
}: DocumentLineTableProps) {
  // Uncontrolled state fallbacks
  const [internalShowLineNumber] = useState(initialShowLineNumber);
  const [internalShowDescription] = useState(initialShowDescription);
  const [internalShowDiscounts] = useState(
    () => initialShowDiscounts ?? (lines?.some((l) => l?.discountType && l?.discountType !== "none") ?? false)
  );
  const [internalShowProjects] = useState(
    () => initialShowProjects ?? (lines?.some((l) => Boolean(l?.projectId)) ?? false)
  );
  const [internalShowLineTaxCodes] = useState(
    () => initialShowLineTaxCodes ?? controlledShowLineTaxCodes ?? true
  );

  const showLineNumber = controlledShowLineNumber ?? internalShowLineNumber;

  const showDescription = controlledShowDescription ?? internalShowDescription;

  const showDiscounts = controlledShowDiscounts ?? internalShowDiscounts;

  const showLineProjects = controlledShowLineProjects ?? internalShowProjects;

  const showLineTaxCodes =
    onShowLineTaxCodesChange !== undefined
      ? controlledShowLineTaxCodes ?? internalShowLineTaxCodes
      : internalShowLineTaxCodes;

  // Only read when the account column is shown (accountFieldName given).
  const accountField = accountFieldName ?? "salesAccountId";
  const resolvedAccountAria =
    accountAriaLabel ?? (accountFieldName === "salesAccountId" ? "sales account" : "expense account");

  const accountComboboxOptions = useMemo<ComboboxOption[]>(
    () => accounts.map((account) => ({ value: account.id, label: account.name, group: account.group })),
    [accounts],
  );

  const taxComboboxOptions = useMemo<ComboboxOption[]>(
    () => taxCodes.map((taxCode) => ({ value: taxCode.id, label: taxCode.name })),
    [taxCodes],
  );

  const projectComboboxOptions = useMemo(() => projectOptions(projects ?? []), [projects]);

  // Default multi-row TSV clipboard paste handler (Excel / Google Sheets import)
  const defaultPasteTSV = useCallback(
    (tsvRows: string[][], startRow: number, startColId: string) => {
      if (!tsvRows.length) return;

      tsvRows.forEach((rowCells, rIdx) => {
        const rowIndex = startRow + rIdx;
        const {
          resolvedItemId,
          resolvedDesc,
          qtyVal,
          resolvedPrice,
          discType,
          discVal,
          resolvedItemAccountId,
          lineData,
        } = resolvePastedTSVRow({
          rowCells,
          startColId,
          items,
          minorUnit,
          itemRate,
          accountFieldName,
          isPurchase: (direction ?? (accountFieldName === "expenseAccountId" ? "purchases" : "sales")) === "purchases",
        });

        if (rowIndex < fields.length) {
          if (resolvedItemId) setValue(`lines.${rowIndex}.itemId`, resolvedItemId, { shouldDirty: true });
          if (resolvedDesc) {
            setValue(`lines.${rowIndex}.description`, resolvedDesc, { shouldDirty: true });
            setValue(`lines.${rowIndex}.descriptionRich`, null, { shouldDirty: true });
          }
          if (qtyVal) setValue(`lines.${rowIndex}.quantity`, qtyVal, { shouldDirty: true });
          if (resolvedPrice) setValue(`lines.${rowIndex}.unitPrice`, resolvedPrice, { shouldDirty: true });
          if (discType !== "none") {
            setValue(`lines.${rowIndex}.discountType`, discType, { shouldDirty: true });
            setValue(`lines.${rowIndex}.discountValue`, discVal, { shouldDirty: true });
          }
          if (resolvedItemAccountId && accountFieldName) {
            setValue(`lines.${rowIndex}.${accountFieldName}`, resolvedItemAccountId, { shouldDirty: true });
          }
        } else {
          onAppend(lineData);
          setTimeout(() => {
            if (resolvedItemId) setValue(`lines.${rowIndex}.itemId`, resolvedItemId, { shouldDirty: true });
            if (resolvedDesc) {
            setValue(`lines.${rowIndex}.description`, resolvedDesc, { shouldDirty: true });
            setValue(`lines.${rowIndex}.descriptionRich`, null, { shouldDirty: true });
          }
            if (qtyVal) setValue(`lines.${rowIndex}.quantity`, qtyVal, { shouldDirty: true });
            if (resolvedPrice) setValue(`lines.${rowIndex}.unitPrice`, resolvedPrice, { shouldDirty: true });
            if (resolvedItemAccountId && accountFieldName) {
              setValue(`lines.${rowIndex}.${accountFieldName}`, resolvedItemAccountId, { shouldDirty: true });
            }
          }, 0);
        }
      });
    },
    [items, fields.length, onAppend, setValue, minorUnit, itemRate, accountFieldName, direction]
  );

  // Column widths are minimums: nothing is ever clipped. Description (or Item when
  // Description is off) takes the space left over; when the columns don't fit, the
  // grid scrolls sideways. Most columns can be widened by dragging the header edge.
  const priceField = plainPrice?.field ?? "unitPrice";
  const columns = useMemo((): DocumentGridColumnDef<any>[] => {
    const cols: DocumentGridColumnDef<any>[] = [];

    // 1. Line Number (#)
    cols.push({
      id: "lineNumber",
      header: "#",
      width: 30,
      align: "center",
      isVisible: showLineNumber,
      isEditable: false,
      // The number is the handle the line is dragged by: it turns into a grip under the pointer.
      renderCell: ({ index, gripProps }) => (
        <span
          {...gripProps}
          title={gripProps ? "Drag to move" : undefined}
          className={cn("group/grip block py-1.5 text-center text-xs font-medium text-muted-foreground select-none", gripProps && "cursor-grab touch-none")}
        >
          <span className={gripProps && "group-hover/grip:hidden"}>{index + 1}</span>
          {gripProps ? <GripVertical className="mx-auto hidden size-4 group-hover/grip:block" /> : null}
        </span>
      ),
    });

    // 2. Item Selector (optional)
    if (items) {
      cols.push({
        id: "item",
        header: "Item",
        width: 150,
        flex: !showDescription,
        resizable: true,
        isEditable: true,
        renderCell: ({ index, line, handleKeyDown }) => (
          <div className="min-w-0">
            <SearchableItemSelect
              items={items}
              value={line?.itemId ?? ""}
              dataGridRow={index}
              dataGridColId="item"
              onKeyDown={(e) => handleKeyDown(e, "item")}
              onChange={(itemId) => {
                setValue(`lines.${index}.itemId`, itemId, { shouldDirty: true, shouldTouch: true });
                // The item brings its own description: formatting of the one it replaces must not come back.
                if (itemId && onItemSelect) setValue(`lines.${index}.descriptionRich`, null, { shouldDirty: true });
                // Another item is no part of what was agreed.
                if (line?.partQuantity) for (const field of ["partQuantity", "partUnitPrice"]) setValue(`lines.${index}.${field}`, "", { shouldDirty: true });
                onItemSelect?.(index, itemId);
              }}
              ariaLabel={`Line ${index + 1} inventory item`}
            />
            <input type="hidden" {...register(`lines.${index}.itemId`)} />
          </div>
        ),
      });
    }

    // 3. Description (Flexible column that expands to fill available container space)
    cols.push({
      id: "description",
      header: "Description",
      width: 130,
      flex: true,
      resizable: true,
      isVisible: showDescription,
      isEditable: true,
      renderCell: ({ index, line, errors: rowErrors, handleKeyDown, minorUnit: cellMinorUnit, currencyCode: cellCurrencyCode }) => {
        const lineError = (rowErrors?.lines as any)?.[index];
        const partText = typedLinePartText(line, cellMinorUnit, (minor) => formatMoney(minor, cellCurrencyCode, cellMinorUnit));
        return (
          <div className="min-w-0">
            <LineDescriptionField
              index={index}
              field={register(`lines.${index}.description`)}
              description={line?.description ?? ""}
              rich={line?.descriptionRich}
              invalid={Boolean(lineError?.description)}
              onChange={({ description, rich }) => {
                setValue(`lines.${index}.descriptionRich`, rich, { shouldDirty: true });
                setValue(`lines.${index}.description`, description, { shouldDirty: true, shouldTouch: true, shouldValidate: Boolean(lineError?.description) });
              }}
              onKeyDown={(e) => handleKeyDown(e, "description")}
            />
            {partText && <p className="px-1.5 text-xs text-muted-foreground">{partText}</p>}
            {lineError?.description && (
              <p className="field-error">{lineError.description.message}</p>
            )}
          </div>
        );
      },
    });

    // 4. Quantity (Qty)
    cols.push({
      id: "quantity",
      header: "Qty",
      width: 66,
      resizable: true,
      align: "right",
      isEditable: true,
      renderCell: ({ index, errors: rowErrors, handleKeyDown }) => {
        const lineError = (rowErrors?.lines as any)?.[index];
        return (
          <div className="min-w-0">
            <Input
              data-grid-row={index}
              data-grid-col-id="quantity"
              aria-invalid={Boolean(lineError?.quantity)}
              className={cn(
                "money text-right w-full min-w-0 text-xs h-8 px-1.5",
                lineError?.quantity && "border-destructive focus-visible:ring-destructive"
              )}
              type="number"
              aria-label={`Line ${index + 1} quantity`}
              {...register(`lines.${index}.quantity`)}
              onKeyDown={(e) => handleKeyDown(e, "quantity")}
            />
            {lineError?.quantity && (
              <p className="field-error">{lineError.quantity.message}</p>
            )}
          </div>
        );
      },
    });

    // 5. Rate / Unit Price
    cols.push({
      id: "unitPrice",
      header: plainPrice?.label ?? <PriceHeading control={control} />,
      isVisible: plainPrice?.shown ?? true,
      width: 96,
      resizable: true,
      align: "right",
      isEditable: true,
      renderCell: ({ index, line, errors: rowErrors, handleKeyDown, minorUnit: cellMinorUnit, currencyCode: cellCurrencyCode }) => {
        const lineError = (rowErrors?.lines as any)?.[index];
        // The schema takes up to 4 decimals; the currency decides (AED 2, BHD 3, JPY 0).
        const priceError: string | undefined = lineError?.[priceField]?.message ?? currencyDecimalsError(line?.[priceField], cellMinorUnit, cellCurrencyCode) ?? undefined;
        return (
          <div className="min-w-0">
            <Input
              data-grid-row={index}
              data-grid-col-id="unitPrice"
              aria-invalid={Boolean(priceError)}
              className={cn(
                "money text-right w-full min-w-0 text-xs h-8 px-1.5",
                priceError && "border-destructive focus-visible:ring-destructive"
              )}
              type="number"
              aria-label={`Line ${index + 1} ${(plainPrice?.label ?? "Unit price").toLowerCase()}`}
              {...register(`lines.${index}.${priceField}`)}
              onKeyDown={(e) => handleKeyDown(e, "unitPrice")}
            />
            {priceError && (
              <p className="field-error">{priceError}</p>
            )}
          </div>
        );
      },
    });

    // 6. Discount
    cols.push({
      id: "discount",
      header: "Discount",
      width: 104,
      resizable: true,
      align: "right",
      isVisible: showDiscounts,
      isEditable: true,
      renderCell: ({ index, line, handleKeyDown }) => (
        <div className="flex items-center h-8 w-full min-w-0 rounded-[6px] border border-border-strong bg-surface-raised overflow-hidden focus-within:border-primary focus-within:ring-1 focus-within:ring-ring">
          <div className="w-11 shrink-0 border-r border-border-strong/60 [&_button]:h-full [&_button]:rounded-none [&_button]:border-0 [&_button]:bg-surface-muted/60 [&_button]:px-1 [&_button]:shadow-none">
            <Select
              size="sm"
              dataGridRow={index}
              dataGridColId="discount"
              ariaLabel={`Line ${index + 1} discount type`}
              value={line?.discountType ?? "none"}
              onValueChange={(next) => setValue?.(`lines.${index}.discountType`, next as never, { shouldDirty: true })}
              onKeyDown={(e) => handleKeyDown(e, "discount")}
              contentClassName="min-w-28"
              options={LINE_DISCOUNT_OPTIONS}
            />
            <input type="hidden" {...register(`lines.${index}.discountType`)} />
          </div>
          {line?.discountType && line.discountType !== "none" ? (
            <input
              data-grid-row={index}
              data-grid-col-id="discountValue"
              aria-label={`Line ${index + 1} discount value`}
              className="money h-full w-full min-w-0 bg-transparent text-right px-1.5 text-xs text-foreground outline-none"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              {...register(`lines.${index}.discountValue`)}
              onKeyDown={(e) => handleKeyDown(e, "discountValue")}
            />
          ) : (
            <span className="h-full w-full flex items-center justify-center text-xs text-muted-foreground/40 select-none bg-surface-muted/20">
              0
            </span>
          )}
        </div>
      ),
    });

    // 7. Account
    cols.push({
      id: "account",
      header: accountColumnLabel,
      width: 96,
      resizable: true,
      isVisible: Boolean(accountFieldName) && showAccounts,
      isEditable: true,
      renderCell: ({ index, line, errors: rowErrors, handleKeyDown }) => {
        const lineError = (rowErrors?.lines as any)?.[index];
        return (
          <div className="min-w-0">
            {line?.itemId && (items || accountField === "salesAccountId") ? (
              // An item posts to its own account; only on a debit note, which moves no stock, its line has one to choose.
              <div className="h-8 flex items-center px-2 rounded-[6px] bg-surface-muted/40 border border-transparent">
                <input type="hidden" {...register(`lines.${index}.${accountField}`)} />
                <span className="text-xs text-muted-foreground italic truncate">Auto (item)</span>
              </div>
            ) : control ? (
              <Controller
                control={control}
                name={`lines.${index}.${accountField}`}
                render={({ field }) => (
                  <Combobox ref={field.ref}
                    options={accountComboboxOptions}
                    value={String(field.value ?? "")}
                    onValueChange={(nextValue) => field.onChange(nextValue)}
                    placeholder={accountPlaceholder ?? "Select account"}
                    searchPlaceholder="Search account…"
                    emptyText="No accounts found."
                    size="sm"
                wrapLabel
                    ariaLabel={`Line ${index + 1} ${resolvedAccountAria}`}
                    ariaInvalid={Boolean(lineError?.[accountField])}
                    dataGridRow={index}
                    dataGridColId="account"
                    onKeyDown={(e) => handleKeyDown(e, "account")}
                  />
                )}
              />
            ) : (
              <Combobox
                options={accountComboboxOptions}
                value={String(line?.[accountField] ?? "")}
                onValueChange={(nextValue) =>
                  setValue?.(`lines.${index}.${accountField}`, nextValue, { shouldDirty: true })
                }
                placeholder={accountPlaceholder ?? "Select account"}
                searchPlaceholder="Search account…"
                emptyText="No accounts found."
                size="sm"
                wrapLabel
                ariaLabel={`Line ${index + 1} ${resolvedAccountAria}`}
                ariaInvalid={Boolean(lineError?.[accountField])}
                dataGridRow={index}
                dataGridColId="account"
                onKeyDown={(e) => handleKeyDown(e, "account")}
              />
            )}
            {lineError?.[accountField] && (
              <p className="field-error">{lineError[accountField].message}</p>
            )}
            {!showLineTaxCodes && (
              <input type="hidden" {...register(`lines.${index}.taxCodeId`)} />
            )}
          </div>
        );
      },
    });

    // 8. Tax Code
    cols.push({
      id: "taxCode",
      header: "Tax code",
      width: 126,
      resizable: true,
      isVisible: showLineTaxCodes,
      isEditable: true,
      renderCell: ({ index, line, errors: rowErrors, handleKeyDown }) => {
        const lineError = (rowErrors?.lines as any)?.[index];
        return (
          <div className="min-w-0">
            {control ? (
              <Controller
                control={control}
                name={`lines.${index}.taxCodeId`}
                render={({ field }) => (
                  <Combobox ref={field.ref}
                    options={taxComboboxOptions}
                    value={String(field.value ?? "")}
                    onValueChange={(nextValue) => field.onChange(nextValue)}
                    placeholder="Tax code"
                    searchPlaceholder="Search VAT code…"
                    emptyText="No tax codes found."
                    size="sm"
                wrapLabel
                    ariaLabel={`Line ${index + 1} tax code`}
                    ariaInvalid={Boolean(lineError?.taxCodeId)}
                    dataGridRow={index}
                    dataGridColId="taxCode"
                    onKeyDown={(e) => handleKeyDown(e, "taxCode")}
                  />
                )}
              />
            ) : (
              <Combobox
                options={taxComboboxOptions}
                value={String(line?.taxCodeId ?? "")}
                onValueChange={(nextValue) =>
                  setValue?.(`lines.${index}.taxCodeId`, nextValue, { shouldDirty: true })
                }
                placeholder="Tax code"
                searchPlaceholder="Search VAT code…"
                emptyText="No tax codes found."
                size="sm"
                wrapLabel
                ariaLabel={`Line ${index + 1} tax code`}
                ariaInvalid={Boolean(lineError?.taxCodeId)}
                dataGridRow={index}
                dataGridColId="taxCode"
                onKeyDown={(e) => handleKeyDown(e, "taxCode")}
              />
            )}
            {lineError?.taxCodeId && (
              <p className="field-error">{lineError.taxCodeId.message}</p>
            )}
          </div>
        );
      },
    });

    // 9. Project Override
    cols.push({
      id: "project",
      header: "Project",
      width: 120,
      resizable: true,
      isVisible: showLineProjects,
      isEditable: true,
      renderCell: ({ index, line, handleKeyDown }) => (
        <div className="min-w-0">
          {control ? (
            <Controller
              control={control}
              name={`lines.${index}.projectId`}
              render={({ field }) => (
                <Combobox ref={field.ref}
                  options={projectComboboxOptions}
                  value={String(field.value ?? "")}
                  onValueChange={(nextValue) => field.onChange(nextValue)}
                  placeholder="Default"
                  clearLabel="Default"
                  allowClear
                  searchPlaceholder="Search project…"
                  emptyText="No projects found."
                  size="sm"
                wrapLabel
                  ariaLabel={`Line ${index + 1} project`}
                  dataGridRow={index}
                  dataGridColId="project"
                  onKeyDown={(e) => handleKeyDown(e, "project")}
                />
              )}
            />
          ) : (
            <Combobox
              options={projectComboboxOptions}
              value={String(line?.projectId ?? "")}
              onValueChange={(nextValue) =>
                setValue?.(`lines.${index}.projectId`, nextValue, { shouldDirty: true })
              }
              placeholder="Default"
              clearLabel="Default"
              allowClear
              searchPlaceholder="Search project…"
              emptyText="No projects found."
              size="sm"
                wrapLabel
              ariaLabel={`Line ${index + 1} project`}
              dataGridRow={index}
              dataGridColId="project"
              onKeyDown={(e) => handleKeyDown(e, "project")}
            />
          )}
        </div>
      ),
    });

    // 9b. Line-level Custom Fields (dynamic columns in DocumentGrid)
    for (const cf of lineCustomFields) {
      const colId = `cf_${cf.id}`;
      cols.push({
        id: colId,
        header: cf.name,
        width: cf.fieldType === "checkbox" ? 64 : cf.fieldType === "date" ? 128 : 110,
        resizable: cf.fieldType !== "checkbox",
        align: cf.fieldType === "checkbox" ? "center" : cf.fieldType === "number" ? "right" : "left",
        isVisible: true,
        isEditable: true,
        renderCell: ({ index, line, handleKeyDown }) => {
          const fieldPath = `lines.${index}.customFields.${cf.id}`;
          if (cf.fieldType === "checkbox") {
            const checked = line?.customFields?.[cf.id] === "true" || line?.customFields?.[cf.id] === true;
            return (
              <div className="flex h-8 items-center justify-center">
                <Checkbox
                  data-grid-row={index}
                  data-grid-col-id={colId}
                  aria-label={`Line ${index + 1} ${cf.name}`}
                  checked={checked}
                  onKeyDown={(e) => handleKeyDown(e, colId)}
                  onCheckedChange={(nextChecked) => setValue(fieldPath, nextChecked ? "true" : "false", { shouldDirty: true })}
                />
              </div>
            );
          }
          if (cf.fieldType === "select") {
            return (
              <>
                <Select
                  size="sm"
                  dataGridRow={index}
                  dataGridColId={colId}
                  ariaLabel={`Line ${index + 1} ${cf.name}`}
                  value={String(line?.customFields?.[cf.id] ?? "")}
                  onValueChange={(next) => setValue?.(fieldPath, next as never, { shouldDirty: true })}
                  onKeyDown={(e) => handleKeyDown(e, colId)}
                  options={[{ value: "", label: "—" }, ...cf.selectOptions.map((opt) => ({ value: opt, label: opt }))]}
                />
                <input type="hidden" {...register(fieldPath)} />
              </>
            );
          }
          return (
            <Input
              data-grid-row={index}
              data-grid-col-id={colId}
              type={cf.fieldType === "date" ? "date" : "text"}
              inputMode={cf.fieldType === "number" ? "decimal" : undefined}
              placeholder={cf.isRequired ? "Required" : ""}
              aria-label={`Line ${index + 1} ${cf.name}`}
              className={cn(
                "w-full min-w-0 text-xs h-8 px-1.5",
                cf.fieldType === "number" && "money text-right",
              )}
              {...register(fieldPath)}
              onKeyDown={(e) => handleKeyDown(e, colId)}
            />
          );
        },
      });
    }

    // 10. VAT amount for the line
    cols.push({
      id: "vatAmount",
      header: "VAT",
      isVisible: !plainPrice,
      width: 84,
      resizable: true,
      align: "right",
      isEditable: false,
      renderCell: ({ preview }) => (
        <div className="text-right pt-1.5 min-w-0">
          <span
            className="money block text-xs text-foreground whitespace-nowrap tabular-nums"
            title={formatMoney(preview?.taxMinor ?? 0, currencyCode, minorUnit)}
          >
            {formatMoney(preview?.taxMinor ?? 0, currencyCode, minorUnit)}
          </span>
        </div>
      ),
    });

    // 11. Amount / Total
    cols.push({
      id: "total",
      header: plainPrice ? "Amount" : "Total",
      isVisible: plainPrice?.shown ?? true,
      width: 106,
      resizable: true,
      align: "right",
      isEditable: false,
      renderCell: ({ preview, line }) => {
        const amount = formatMoney(plainPrice ? plainAmountMinor(line?.quantity, line?.[priceField], minorUnit) : (preview?.grossMinor ?? 0), currencyCode, minorUnit);
        return (
        <div className="text-right pt-1.5 min-w-0">
          <span
            className="money block text-xs font-semibold text-foreground whitespace-nowrap tabular-nums"
            title={amount}
          >
            {amount}
          </span>
        </div>
        );
      },
    });

    // 12. Actions
    cols.push({
      id: "actions",
      header: (
        <span className="relative inline-block">
          <span className="sr-only">Actions</span>
        </span>
      ),
      width: 36,
      align: "center",
      isEditable: false,
      renderCell: ({ index, isFirstRow, isLastRow, duplicateLine, removeLine, moveLineUp, moveLineDown }) => {
        const hasExtraActions = Boolean(duplicateLine || moveLineUp || moveLineDown);
        if (!hasExtraActions) {
          return (
            <div className="flex items-center justify-center pt-1">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7 text-muted-foreground hover:text-danger hover:bg-danger/10"
                aria-label={`Remove line ${index + 1}`}
                disabled={isFirstRow && isLastRow}
                title={isFirstRow && isLastRow ? "At least one line is required" : "Delete line"}
                onClick={() => removeLine(index)}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </div>
          );
        }

        return (
          <div className="flex items-center justify-center pt-1">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7 text-muted-foreground hover:text-foreground hover:bg-surface-muted"
                  aria-label={`Line ${index + 1} actions`}
                  title="Line actions"
                >
                  <MoreHorizontal className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-40">
                {duplicateLine && (
                  <DropdownMenuItem onClick={() => duplicateLine(index)}>
                    <Copy className="size-3.5 mr-2" /> Duplicate line
                  </DropdownMenuItem>
                )}
                {moveLineUp && (
                  <DropdownMenuItem disabled={isFirstRow} onClick={() => moveLineUp(index)}>
                    <ArrowUp className="size-3.5 mr-2" /> Move up
                  </DropdownMenuItem>
                )}
                {moveLineDown && (
                  <DropdownMenuItem disabled={isLastRow} onClick={() => moveLineDown(index)}>
                    <ArrowDown className="size-3.5 mr-2" /> Move down
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  disabled={isFirstRow && isLastRow}
                  className="text-danger focus:text-danger"
                  onClick={() => removeLine(index)}
                >
                  <Trash2 className="size-3.5 mr-2" /> Delete line
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        );
      },
    });

    const linesHeld = holds(held, "lines");
    const goodsHeld = holds(held, "goods");
    /** Whether this cell is held; a delivered line keeps its item and quantity, the others don't. */
    const isHeld = (column: string, line: any) => {
      if (column === "account") return holds(held, "accounts");
      if (column === "project") return holds(held, "projects");
      if (column === "item" || column === "quantity" || column === "actions") return linesHeld || (goodsHeld && (column === "item" || Boolean(line?.itemId)));
      // What stock came in at.
      if (column === "unitPrice" && plainPrice?.field === "unitCost" && goodsHeld) return Boolean(line?.itemId);
      return linesHeld && (column === "unitPrice" || column === "discount" || column === "taxCode");
    };
    if (!held?.length) return cols;
    return cols.map((column) => ({ ...column, renderCell: (context) => (
      <Held when={isHeld(column.id, context.line)}>{column.id === "actions" && isHeld("actions", context.line) ? null : column.renderCell(context)}</Held>
    ) }));
  }, [
    held,
    showLineNumber,
    items,
    plainPrice,
    showDescription,
    showDiscounts,
    showAccounts,
    accountColumnLabel,
    accountFieldName,
    accountField,
    resolvedAccountAria,
    accountPlaceholder,
    accountComboboxOptions,
    showLineTaxCodes,
    taxComboboxOptions,
    showLineProjects,
    projectComboboxOptions,
    currencyCode,
    minorUnit,
    control,
    register,
    setValue,
    onItemSelect,
    lineCustomFields,
    priceField,
  ]);

  return (
    <div>
      {typeof errors?.lines?.message === "string" && (
        <p className="field-error mb-2">{errors.lines.message}</p>
      )}

      {control ? (
        <LineColumnsAutoReveal
          control={control}
          defaultSalesAccountId={defaultSalesAccountId}
          accountRefused={Array.isArray(errors?.lines) && errors.lines.some((line: any) => line?.[accountField])}
          onShowAccountsChange={onShowAccountsChange}
          onShowDiscountsChange={onShowDiscountsChange}
          onShowLineProjectsChange={onShowLineProjectsChange}
          onShowLineTaxCodesChange={onShowLineTaxCodesChange}
        />
      ) : null}

      <DocumentGrid
        columns={columns}
        fields={fields}
        lines={lines}
        previews={previews}
        register={register}
        control={control}
        errors={errors}
        taxCodes={taxCodes}
        minorUnit={minorUnit}
        currencyCode={currencyCode}
        amountsIncludeTax={amountsIncludeTax}
        onAppend={holds(held, "lines") ? undefined : () => onAppend()}
        onRemove={onRemove}
        onDuplicate={onDuplicate}
        onMove={holds(held, "lines") ? undefined : onMove}
        onPasteTSV={holds(held, "lines", "goods") ? undefined : onPasteTSV ?? defaultPasteTSV}
      />

    </div>
  );
}

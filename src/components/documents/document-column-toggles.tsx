"use client";

import { Controller, type Control, type FieldValues, type Path, type UseFormRegisterReturn } from "react-hook-form";
import { SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { ComboboxOption } from "@/components/ui/combobox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/cn";
import { DocumentDiscountField, compactSelectClass } from "./document-discount-field";

export interface LineColumnsMenuProps {
  showLineNumber: boolean;
  onShowLineNumberChange: (show: boolean) => void;
  showDescription: boolean;
  onShowDescriptionChange: (show: boolean) => void;
  showDiscounts: boolean;
  onShowDiscountsChange: (show: boolean) => void;
  showLineProjects: boolean;
  onShowLineProjectsChange: (show: boolean) => void;
  showLineTaxCodes?: boolean;
  onShowLineTaxCodesChange?: (show: boolean) => void;
}

/** "Line columns": which optional columns the line table shows (in the Line items header). */
export function LineColumnsMenu({
  showLineNumber,
  onShowLineNumberChange,
  showDescription,
  onShowDescriptionChange,
  showDiscounts,
  onShowDiscountsChange,
  showLineProjects,
  onShowLineProjectsChange,
  showLineTaxCodes,
  onShowLineTaxCodesChange,
}: LineColumnsMenuProps) {
  const option = (label: string, checked: boolean, onChange: (show: boolean) => void) => (
    <label className="flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground cursor-pointer select-none transition-colors">
      <Checkbox checked={checked} onCheckedChange={(value) => onChange(Boolean(value))} aria-label={`Column ${label}`} />
      <span>Column · {label}</span>
    </label>
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="secondary" size="sm" className="h-7 gap-1.5 text-xs">
          <SlidersHorizontal className="size-3.5 text-muted-foreground" />
          <span>Line columns</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52 p-2">
        <DropdownMenuLabel className="px-1.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          Visible Line Columns
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <div className="space-y-2 px-1.5 py-1.5">
          {option("Line number", showLineNumber, onShowLineNumberChange)}
          {option("Description", showDescription, onShowDescriptionChange)}
          {option("Discount", showDiscounts, onShowDiscountsChange)}
          {onShowLineTaxCodesChange && showLineTaxCodes !== undefined ? option("Tax code", showLineTaxCodes, onShowLineTaxCodesChange) : null}
          {option("Project", showLineProjects, onShowLineProjectsChange)}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export interface DocumentPricingOptionsProps<TFieldValues extends FieldValues = FieldValues> {
  control?: Control<TFieldValues>;
  /** Default tax for new lines; changing it updates the lines (handled by the form). */
  defaultTax?: { options: ComboboxOption[]; value: string; onChange: (taxCodeId: string) => void };
  showAmountsIncludeTaxToggle?: boolean;
  registerAmountsIncludeTax?: UseFormRegisterReturn;
  /** "Discount on total" (needs `control`). */
  showDocumentDiscount?: boolean;
  className?: string;
}

const optionLabel = "flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer select-none";

/**
 * How the document is priced, below the line items: default tax, whether
 * amounts include tax, and the discount on the total.
 */
export function DocumentPricingOptions<TFieldValues extends FieldValues = FieldValues>({
  control,
  defaultTax,
  showAmountsIncludeTaxToggle = false,
  registerAmountsIncludeTax,
  showDocumentDiscount = false,
  className,
}: DocumentPricingOptionsProps<TFieldValues>) {
  const formControl = control as unknown as Control<FieldValues> | undefined;
  return (
    <div className={cn("flex flex-col gap-2 rounded-lg border border-border/80 bg-surface-muted/20 px-3.5 py-2.5", className)}>
      {defaultTax ? (
        <label className={cn(optionLabel, "gap-3")}>
          <span>Default tax</span>
          <select
            aria-label="Default tax"
            value={defaultTax.value}
            onChange={(event) => defaultTax.onChange(event.target.value)}
            className={cn(compactSelectClass, "w-44 rounded-[6px] border border-border-strong")}
          >
            {defaultTax.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {formControl && showAmountsIncludeTaxToggle ? (
        <Controller
          control={formControl}
          name={"amountsIncludeTax" as Path<FieldValues>}
          render={({ field }) => (
            <label className={optionLabel}>
              <Checkbox checked={Boolean(field.value)} onCheckedChange={(checked) => field.onChange(Boolean(checked))} aria-label="Amounts are tax inclusive" />
              <span>Amounts are tax inclusive</span>
            </label>
          )}
        />
      ) : registerAmountsIncludeTax ? (
        <label className={optionLabel}>
          <input type="checkbox" className="size-4 rounded-[4px] border-border-strong accent-primary cursor-pointer" {...registerAmountsIncludeTax} />
          <span>Amounts are tax inclusive</span>
        </label>
      ) : null}
      {showDocumentDiscount && formControl ? <DocumentDiscountField control={formControl} /> : null}
    </div>
  );
}

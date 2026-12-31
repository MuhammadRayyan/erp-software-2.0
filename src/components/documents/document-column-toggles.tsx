"use client";

import { useState } from "react";
import { useController, useWatch, type Control, type FieldValues, type Path } from "react-hook-form";
import { useVatRegistered } from "@/components/vat-registered-provider";
import { Columns3 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox-field";
import type { ComboboxOption } from "@/components/ui/combobox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/cn";
import { lineTaxCodeIds } from "./document-calculations";
import { DocumentDiscountField } from "./document-discount-field";
import { Select } from "@/components/ui/select";

export interface LineColumnsMenuProps {
  showLineNumber: boolean;
  onShowLineNumberChange: (show: boolean) => void;
  showDescription: boolean;
  onShowDescriptionChange: (show: boolean) => void;
  /** Sales documents with accounts on their lines; elsewhere the account always shows. */
  showAccounts?: boolean;
  onShowAccountsChange?: (show: boolean) => void;
  /** Left out on documents without discounts. */
  showDiscounts?: boolean;
  onShowDiscountsChange?: (show: boolean) => void;
  /** Delivery notes: prices are optional. */
  showPrices?: boolean;
  onShowPricesChange?: (show: boolean) => void;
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
  showAccounts,
  onShowAccountsChange,
  showDiscounts,
  onShowDiscountsChange,
  showPrices,
  onShowPricesChange,
  showLineProjects,
  onShowLineProjectsChange,
  showLineTaxCodes,
  onShowLineTaxCodesChange,
}: LineColumnsMenuProps) {
  const option = (label: string, checked: boolean, onChange: (show: boolean) => void) => (
    <CheckboxField className="text-xs" checked={checked} onCheckedChange={(value) => onChange(Boolean(value))} label={label} />
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="secondary" size="sm" className="h-7 gap-1.5 text-xs">
          <Columns3 className="size-3.5 text-muted-foreground" />
          <span>Line columns</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52 p-1">
        <div className="space-y-2 px-2 py-1.5">
          {option("Line number", showLineNumber, onShowLineNumberChange)}
          {option("Description", showDescription, onShowDescriptionChange)}
          {onShowPricesChange && showPrices !== undefined ? option("Prices", showPrices, onShowPricesChange) : null}
          {onShowDiscountsChange && showDiscounts !== undefined ? option("Discount", showDiscounts, onShowDiscountsChange) : null}
          {onShowAccountsChange && showAccounts !== undefined ? option("Account", showAccounts, onShowAccountsChange) : null}
          {onShowLineTaxCodesChange && showLineTaxCodes !== undefined ? option("Tax code", showLineTaxCodes, onShowLineTaxCodesChange) : null}
          {option("Project", showLineProjects, onShowLineProjectsChange)}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export interface DocumentPricingOptionsProps<TFieldValues extends FieldValues = FieldValues> {
  control?: Control<TFieldValues>;
  /**
   * "Default tax": shows the lines' shared tax code, or "Mixed" when they differ
   * (`value` only when there are no lines). Choosing one updates every line (handled by the form).
   */
  defaultTax?: DefaultTaxProps;
  showAmountsIncludeTaxToggle?: boolean;
  /** "Discount on total" (needs `control`). */
  showDocumentDiscount?: boolean;
  /** The document's currency (a compact DocumentCurrencyFields), first in the box. */
  currency?: React.ReactNode;
  /** The document's own pricing fields, last in the box (after the discount on total). */
  extra?: React.ReactNode;
  className?: string;
}

type DefaultTaxProps = { options: ComboboxOption[]; value: string; onChange: (taxCodeId: string) => void };

/** The "Default tax" value as the lines have it: their shared code, "" when they differ. */
function LinesDefaultTaxSelect({ control, defaultTax }: { control: Control<FieldValues>; defaultTax: DefaultTaxProps }) {
  const lines = useWatch({ control, name: "lines" as Path<FieldValues> }) as { taxCodeId?: string | null }[] | undefined;
  const ids = lineTaxCodeIds(lines);
  const mixed = ids.length > 1;
  const value = ids.length === 0 ? defaultTax.value : mixed ? "" : ids[0];
  return <DefaultTaxSelect defaultTax={defaultTax} value={value} placeholder={mixed ? "Mixed" : undefined} />;
}

function DefaultTaxSelect({ defaultTax, value, placeholder }: { defaultTax: DefaultTaxProps; value: string; placeholder?: string }) {
  return <Select searchable size="sm" ariaLabel="Default tax" value={value} placeholder={placeholder} onValueChange={defaultTax.onChange} options={defaultTax.options} />;
}

const optionLabel = "flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer select-none";

/** Not there while the business isn't registered for VAT, except on a document whose prices include it already. */
function PricesIncludeVat({ control }: { control: Control<FieldValues> }) {
  const registered = useVatRegistered();
  const { field } = useController({ control, name: "amountsIncludeTax" });
  const [used, setUsed] = useState(Boolean(field.value));
  if (field.value && !used) setUsed(true);
  if (!registered && !used) return null;
  return <CheckboxField className="text-xs" checked={Boolean(field.value)} onCheckedChange={(checked) => field.onChange(Boolean(checked))} label="Prices include VAT" />;
}

/**
 * How the document is priced, below the line items: currency, default tax,
 * whether amounts include tax, and the discount on the total.
 */
export function DocumentPricingOptions<TFieldValues extends FieldValues = FieldValues>({
  control,
  defaultTax,
  showAmountsIncludeTaxToggle = false,
  showDocumentDiscount = false,
  currency,
  extra,
  className,
}: DocumentPricingOptionsProps<TFieldValues>) {
  const formControl = control as unknown as Control<FieldValues> | undefined;
  return (
    <div className={cn("flex flex-col gap-2 rounded-lg border border-border/80 bg-surface-muted/20 px-3.5 py-2.5", className)}>
      {currency}
      {defaultTax ? (
        <div className={cn(optionLabel, "cursor-default gap-3")}>
          <span className="w-20 shrink-0">Default tax</span>
          <div className="w-44">
            {formControl ? <LinesDefaultTaxSelect control={formControl} defaultTax={defaultTax} /> : <DefaultTaxSelect defaultTax={defaultTax} value={defaultTax.value} />}
          </div>
        </div>
      ) : null}
      {formControl && showAmountsIncludeTaxToggle ? (
        <PricesIncludeVat control={formControl} />
      ) : null}
      {showDocumentDiscount && formControl ? <DocumentDiscountField control={formControl} /> : null}
      {extra}
    </div>
  );
}

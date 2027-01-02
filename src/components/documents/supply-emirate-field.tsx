"use client";

import type { Control } from "react-hook-form";
import { Label } from "@/components/ui/label";
import { FormSelect } from "@/components/ui/select";
import { emirateLabels, emirates } from "@/modules/tax/uae-vat-config";

const OPTIONS = emirates.map((emirate) => ({ value: emirate, label: emirateLabels[emirate] }));

/** The emirate a sales document's VAT is reported in, for one that differs from Settings (`differingSupplyEmirate`). */
export function SupplyEmirateField({ control }: { control: Control<any> }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor="supplyEmirate">VAT emirate</Label>
      <FormSelect control={control} name="supplyEmirate" id="supplyEmirate" ariaLabel="VAT emirate" options={OPTIONS} />
    </div>
  );
}

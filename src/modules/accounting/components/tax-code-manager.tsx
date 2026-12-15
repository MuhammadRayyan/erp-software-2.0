"use client";

import { useMemo, useState } from "react";
import { MoreHorizontal, Pencil, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RowActiveMenuItem } from "@/components/batch/row-active-menu-item";
import { useActionPermission } from "@/components/permissions-provider";
import { isRowOpenClick } from "@/components/ui/data-table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { BatchActionResult } from "@/modules/shared/batch";
import { useColumns, type PlainColumn } from "@/components/columns-dropdown";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { rateBasisPointsToPercent } from "../calculations/money";
import { saveTaxCodeAction } from "../actions";
import type { TaxCodeInput } from "../tax-code-input";
import { EXEMPTION_REASON_CODES } from "@/modules/einvoicing/domain/codelists";
import { taxDirectionLabels, vatCategoryLabels, type TaxDirection, type VatCategory } from "@/modules/tax/uae-vat-config";
import { FormError } from "@/components/form-error";
import { Select } from "@/components/ui/select";
import { fieldErrorProps } from "@/lib/form-errors";

type TaxCodeRow = {
  id: string;
  name: string;
  rateBasisPoints: number;
  direction: TaxDirection;
  vatCategory: VatCategory | null;
  salesTaxAccountId: string | null;
  purchaseTaxAccountId: string | null;
  isRecoverable: boolean;
  isActive: boolean;
  exemptionReasonCode?: string | null;
};


const DIRECTION_OPTIONS = [
  { value: "sales", label: "Sales" },
  { value: "purchases", label: "Purchases" },
  { value: "both", label: "Both" },
];
const VAT_CATEGORY_OPTIONS = [
  { value: "standard", label: "Standard" },
  { value: "zero_rated", label: "Zero rated" },
  { value: "exempt", label: "Exempt" },
  { value: "out_of_scope", label: "Out of scope" },
  { value: "reverse_charge", label: "Reverse charge" },
  { value: "import", label: "Import" },
];
const TAX_CODE_NOUN = { one: "tax code", many: "tax codes" };

function toInput(code: TaxCodeRow): TaxCodeInput {
  return {
    name: code.name,
    rate: rateBasisPointsToPercent(code.rateBasisPoints),
    direction: code.direction,
    vatCategory: code.vatCategory ?? "out_of_scope",
    salesTaxAccountId: code.salesTaxAccountId ?? "",
    purchaseTaxAccountId: code.purchaseTaxAccountId ?? "",
    isRecoverable: code.isRecoverable,
    exemptionReasonCode: (code.exemptionReasonCode ?? "") as TaxCodeInput["exemptionReasonCode"],
    isActive: code.isActive,
  };
}

const EXEMPTION_REASON_OPTIONS = [{ value: "", label: "Not set" }, ...EXEMPTION_REASON_CODES.map((reason) => ({ value: reason.code, label: `${reason.code} — ${reason.name}` }))];

export function TaxCodeManager({
  businessId,
  taxCodes,
  liabilityAccounts,
  assetAccounts,
}: {
  businessId: string;
  taxCodes: TaxCodeRow[];
  liabilityAccounts: { id: string; name: string }[];
  assetAccounts: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<TaxCodeRow | null | undefined>(undefined);
  const [values, setValues] = useState<TaxCodeInput>({ name: "", rate: "0", direction: "both", vatCategory: "out_of_scope", salesTaxAccountId: "", purchaseTaxAccountId: "", isRecoverable: false, isActive: true, exemptionReasonCode: "" });
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [serverError, setServerError] = useState("");
  const [pending, setPending] = useState(false);

  const canEdit = useActionPermission("edit");

  function open(code?: TaxCodeRow) {
    setEditing(code ?? null);
    setValues(code ? toInput(code) : { name: "", rate: "0", direction: "both", vatCategory: "out_of_scope", salesTaxAccountId: "", purchaseTaxAccountId: "", isRecoverable: false, isActive: true, exemptionReasonCode: "" });
    setErrors({});
    setServerError("");
  }

  /** The row menu's Activate / Deactivate: the dialog's save with only "Active" changed. */
  async function setActive(code: TaxCodeRow, active: boolean): Promise<BatchActionResult> {
    const result = await saveTaxCodeAction(businessId, code.id, { ...toInput(code), isActive: active });
    return result.error
      ? { successCount: 0, failedCount: 1, errors: [{ id: code.id, number: code.name, error: result.error }] }
      : { successCount: 1, failedCount: 0, errors: [] };
  }

  async function save() {
    setPending(true);
    const result = await saveTaxCodeAction(businessId, editing?.id ?? null, values);
    setPending(false);
    setErrors(result.fieldErrors ?? {});
    if (result.error) return setServerError(result.error);
    setEditing(undefined);
    toast.success(editing ? "Tax code updated" : "Tax code created");
    router.refresh();
  }

  const columns = useMemo<PlainColumn<TaxCodeRow>[]>(() => [
    { id: "name", header: "Tax code", enableHiding: false, className: "font-medium", cell: (code) => code.name },
    { id: "rate", header: "Rate", headerClassName: "text-right!", className: "money text-right", cell: (code) => `${rateBasisPointsToPercent(code.rateBasisPoints)}%` },
    { id: "direction", header: "Used for", cell: (code) => taxDirectionLabels[code.direction] },
    { id: "vatCategory", header: "VAT category", cell: (code) => (code.vatCategory ? vatCategoryLabels[code.vatCategory] : <Badge tone="warning">Needs review</Badge>) },
    { id: "isRecoverable", header: "Claimable", cell: (code) => (code.isRecoverable ? "Yes" : "No") },
    { id: "salesTaxAccount", header: "Sales tax account", className: "text-muted-foreground", cell: (code) => liabilityAccounts.find((item) => item.id === code.salesTaxAccountId)?.name ?? "Not required" },
    { id: "purchaseTaxAccount", header: "Purchase tax account", className: "text-muted-foreground", cell: (code) => assetAccounts.find((item) => item.id === code.purchaseTaxAccountId)?.name ?? "Not required" },
    { id: "status", header: "Status", cell: (code) => <Badge tone={code.isActive ? "success" : "neutral"}>{code.isActive ? "Active" : "Inactive"}</Badge> },
  ], [assetAccounts, liabilityAccounts]);
  const { dropdown, shownColumns } = useColumns({ storageKey: "tax-codes", businessId, columns });

  return (
    <>
      <div className="mb-4 flex justify-end gap-2">{dropdown}<Button permission="edit" onClick={() => open()}><Plus className="size-4" /> New tax code</Button></div>
      <div className="data-panel overflow-x-auto">
        <table className="data-table min-w-table-2xl">
          <thead><tr>{shownColumns.map((column) => <th key={column.id} className={column.headerClassName}>{column.header}</th>)}<th className="w-12"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{taxCodes.map((code) => (
            <tr key={code.id} className={canEdit ? "cursor-pointer" : undefined} onClick={canEdit ? (event) => { if (isRowOpenClick(event)) open(code); } : undefined}>
              {shownColumns.map((column) => <td key={column.id} className={column.className}>{column.cell(code)}</td>)}
              <td className="text-right">
                {canEdit ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon" className="size-7 text-muted-foreground hover:text-foreground" aria-label={`Actions for ${code.name}`}>
                        <MoreHorizontal className="size-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-44">
                      <DropdownMenuItem permission="edit" onSelect={() => open(code)}>
                        <Pencil className="size-4 text-muted-foreground" /> Edit
                      </DropdownMenuItem>
                      {/* A code still waiting for its VAT category is activated from the dialog, where the category is chosen. */}
                      {code.vatCategory ? (
                        <RowActiveMenuItem id={code.id} active={code.isActive} noun={TAX_CODE_NOUN} setActive={(_ids, active) => setActive(code, active)} />
                      ) : null}
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <DialogRoot open={editing !== undefined} onOpenChange={(isOpen) => !isOpen && setEditing(undefined)}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>{editing ? "Edit tax code" : "New tax code"}</DialogTitle>
          <div className="mt-5 space-y-4">
            <div className="space-y-1.5"><Label htmlFor="tax-name" required>Name</Label><Input id="tax-name" value={values.name} onChange={(event) => setValues((current) => ({ ...current, name: event.target.value }))} {...fieldErrorProps("name", errors.name)} />{errors.name && <p className="field-error">{errors.name[0]}</p>}</div>
            <div className="space-y-1.5"><Label htmlFor="tax-rate" required>Rate %</Label><Input id="tax-rate" type="number" min="0" max="100" step="0.01" value={values.rate} onChange={(event) => setValues((current) => ({ ...current, rate: event.target.value }))} {...fieldErrorProps("rate", errors.rate)} />{errors.rate && <p className="field-error">{errors.rate[0]}</p>}</div>
            <div className="grid gap-4 sm:grid-cols-2"><div className="space-y-1.5"><Label htmlFor="tax-direction">Used for</Label><Select id="tax-direction" ariaLabel="Used for" value={values.direction} onValueChange={(value) => setValues((current) => ({ ...current, direction: value as TaxDirection }))} options={DIRECTION_OPTIONS} /></div><div className="space-y-1.5"><Label htmlFor="vat-category" required>VAT category</Label><Select id="vat-category" ariaLabel="VAT category" value={values.vatCategory} onValueChange={(value) => setValues((current) => ({ ...current, vatCategory: value as VatCategory, ...(value === "reverse_charge" || value === "import" ? { direction: "purchases" as TaxDirection } : {}) }))} options={VAT_CATEGORY_OPTIONS} /></div></div>
            {values.vatCategory === "exempt" && <div className="space-y-1.5"><Label htmlFor="exemption-reason">Exemption reason <span className="font-normal text-muted-foreground">(for e-invoices)</span></Label><Select id="exemption-reason" ariaLabel="Exemption reason (for e-invoices)" value={values.exemptionReasonCode ?? ""} onValueChange={(value) => setValues((current) => ({ ...current, exemptionReasonCode: value as TaxCodeInput["exemptionReasonCode"] }))} options={EXEMPTION_REASON_OPTIONS} />{!values.exemptionReasonCode && <p className="text-xs text-warning">Needed for e-invoices: sales with this code are held as “Needs data” until a reason is set.</p>}</div>}
            <div className="space-y-1.5"><Label htmlFor="tax-account">Sales tax account</Label><Select searchable id="tax-account" ariaLabel="Sales tax account" value={values.salesTaxAccountId} onValueChange={(value) => setValues((current) => ({ ...current, salesTaxAccountId: value }))} options={[{ value: "", label: "Not required for 0%" }, ...liabilityAccounts.map((account) => ({ value: account.id, label: account.name }))]} /></div>
            <div className="space-y-1.5"><Label htmlFor="purchase-tax-account">Purchase tax account</Label><Select searchable id="purchase-tax-account" ariaLabel="Purchase tax account" value={values.purchaseTaxAccountId} onValueChange={(value) => setValues((current) => ({ ...current, purchaseTaxAccountId: value }))} options={[{ value: "", label: "Not required for 0%" }, ...assetAccounts.map((account) => ({ value: account.id, label: account.name }))]} /></div>
            <CheckboxField
              className="min-h-9 items-center"
              checked={values.isRecoverable}
              onCheckedChange={(checked) =>
                setValues((current) => ({ ...current, isRecoverable: Boolean(checked) }))
              }
              label="VAT can be claimed back"
            />
            <CheckboxField
              className="min-h-9 items-center"
              checked={values.isActive}
              onCheckedChange={(checked) =>
                setValues((current) => ({ ...current, isActive: Boolean(checked) }))
              }
              label="Active"
            />
          </div>
          {serverError && <FormError message={serverError} />}
          <div className="mt-5 flex justify-end gap-2"><Button press variant="ghost" onClick={() => setEditing(undefined)}>Cancel</Button><Button permission={"save"} onClick={save} disabled={pending}>{editing ? "Save changes" : "Create tax code"}</Button></div>
        </DialogContent>
      </DialogRoot>
    </>
  );
}

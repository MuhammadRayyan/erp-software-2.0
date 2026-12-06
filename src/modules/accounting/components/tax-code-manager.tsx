"use client";

import { useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogContent, DialogDescription, DialogRoot, DialogTitle } from "@/components/ui/dialog";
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
  { value: "zero_rated", label: "Zero Rated" },
  { value: "exempt", label: "Exempt" },
  { value: "out_of_scope", label: "Out of Scope" },
  { value: "reverse_charge", label: "Reverse Charge" },
  { value: "import", label: "Import" },
];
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

  function open(code?: TaxCodeRow) {
    setEditing(code ?? null);
    setValues(code ? {
      name: code.name,
      rate: rateBasisPointsToPercent(code.rateBasisPoints),
      direction: code.direction,
      vatCategory: code.vatCategory ?? "out_of_scope",
      salesTaxAccountId: code.salesTaxAccountId ?? "",
      purchaseTaxAccountId: code.purchaseTaxAccountId ?? "",
      isRecoverable: code.isRecoverable,
      exemptionReasonCode: (code.exemptionReasonCode ?? "") as TaxCodeInput["exemptionReasonCode"],
      isActive: code.isActive,
    } : { name: "", rate: "0", direction: "both", vatCategory: "out_of_scope", salesTaxAccountId: "", purchaseTaxAccountId: "", isRecoverable: false, isActive: true, exemptionReasonCode: "" });
    setErrors({});
    setServerError("");
  }

  async function save() {
    setPending(true);
    const result = await saveTaxCodeAction(businessId, editing?.id ?? null, values);
    setPending(false);
    setErrors(result.fieldErrors ?? {});
    if (result.error) return setServerError(result.error);
    setEditing(undefined);
    toast.success(editing ? "Tax code updated." : "Tax code created.");
    router.refresh();
  }

  return (
    <>
      <div className="mb-4 flex justify-end"><Button permission="edit" onClick={() => open()}><Plus className="size-4" /> New Tax Code</Button></div>
      <div className="data-panel overflow-x-auto">
        <table className="data-table min-w-table-2xl">
          <thead><tr><th>Tax code</th><th className="text-right!">Rate</th><th>Direction</th><th>VAT category</th><th>Recoverable</th><th>Sales tax account</th><th>Purchase tax account</th><th>Status</th><th className="w-20"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{taxCodes.map((code) => {
            const account = liabilityAccounts.find((item) => item.id === code.salesTaxAccountId);
            const purchaseAccount = assetAccounts.find((item) => item.id === code.purchaseTaxAccountId);
            return <tr key={code.id}><td className="font-medium">{code.name}</td><td className="money text-right">{rateBasisPointsToPercent(code.rateBasisPoints)}%</td><td>{taxDirectionLabels[code.direction]}</td><td>{code.vatCategory ? vatCategoryLabels[code.vatCategory] : <Badge tone="warning">Needs review</Badge>}</td><td>{code.isRecoverable ? "Yes" : "No"}</td><td className="text-muted-foreground">{account ? `${account.name}` : "Not required"}</td><td className="text-muted-foreground">{purchaseAccount ? `${purchaseAccount.name}` : "Not required"}</td><td><Badge tone={code.isActive ? "success" : "neutral"}>{code.isActive ? "Active" : "Inactive"}</Badge></td><td><Button press permission={"edit"} variant="ghost" size="sm" onClick={() => open(code)}><Pencil className="size-3.5" /> Edit</Button></td></tr>;
          })}</tbody>
        </table>
      </div>
      <DialogRoot open={editing !== undefined} onOpenChange={(isOpen) => !isOpen && setEditing(undefined)}>
        <DialogContent>
          <DialogTitle>{editing ? "Edit tax code" : "New tax code"}</DialogTitle>
          <DialogDescription>Classification is preserved on posted tax entries. Changing a used code affects future postings only.</DialogDescription>
          <div className="mt-5 space-y-4">
            <div className="space-y-1.5"><Label htmlFor="tax-name" required>Name</Label><Input id="tax-name" value={values.name} onChange={(event) => setValues((current) => ({ ...current, name: event.target.value }))} {...fieldErrorProps("name", errors.name)} />{errors.name && <p className="field-error">{errors.name[0]}</p>}</div>
            <div className="space-y-1.5"><Label htmlFor="tax-rate" required>Rate %</Label><Input id="tax-rate" type="number" min="0" max="100" step="0.01" value={values.rate} onChange={(event) => setValues((current) => ({ ...current, rate: event.target.value }))} {...fieldErrorProps("rate", errors.rate)} />{errors.rate && <p className="field-error">{errors.rate[0]}</p>}</div>
            <div className="grid gap-4 sm:grid-cols-2"><div className="space-y-1.5"><Label htmlFor="tax-direction">Direction</Label><Select id="tax-direction" ariaLabel="Direction" value={values.direction} onValueChange={(value) => setValues((current) => ({ ...current, direction: value as TaxDirection }))} options={DIRECTION_OPTIONS} /></div><div className="space-y-1.5"><Label htmlFor="vat-category" required>VAT category</Label><Select id="vat-category" ariaLabel="VAT category" value={values.vatCategory} onValueChange={(value) => setValues((current) => ({ ...current, vatCategory: value as VatCategory }))} options={VAT_CATEGORY_OPTIONS} /></div></div>
            {values.vatCategory === "exempt" && <div className="space-y-1.5"><Label htmlFor="exemption-reason">Exemption reason <span className="font-normal text-muted-foreground">(for e-invoices)</span></Label><Select id="exemption-reason" ariaLabel="Exemption reason (for e-invoices)" value={values.exemptionReasonCode ?? ""} onValueChange={(value) => setValues((current) => ({ ...current, exemptionReasonCode: value as TaxCodeInput["exemptionReasonCode"] }))} options={EXEMPTION_REASON_OPTIONS} />{!values.exemptionReasonCode && <p className="text-xs text-warning">Needed for e-invoices: sales with this code are held as “Needs data” until a reason is set (rule ibr-167-ae).</p>}</div>}
            {values.vatCategory === "reverse_charge" && (values.direction === "sales" || values.direction === "both") && <p className="text-xs text-muted-foreground sm:col-span-2">Reverse-charge sales are not e-invoiced yet; such invoices are listed as “Not applicable” in the e-invoice register.</p>}
            <div className="space-y-1.5"><Label htmlFor="tax-account">Sales tax account</Label><Select searchable id="tax-account" ariaLabel="Sales tax account" value={values.salesTaxAccountId} onValueChange={(value) => setValues((current) => ({ ...current, salesTaxAccountId: value }))} options={[{ value: "", label: "Not required for 0%" }, ...liabilityAccounts.map((account) => ({ value: account.id, label: account.name }))]} /></div>
            <div className="space-y-1.5"><Label htmlFor="purchase-tax-account">Purchase tax account</Label><Select searchable id="purchase-tax-account" ariaLabel="Purchase tax account" value={values.purchaseTaxAccountId} onValueChange={(value) => setValues((current) => ({ ...current, purchaseTaxAccountId: value }))} options={[{ value: "", label: "Not required for 0%" }, ...assetAccounts.map((account) => ({ value: account.id, label: account.name }))]} /></div>
            <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm">
              <Checkbox
                checked={values.isRecoverable}
                onCheckedChange={(checked) =>
                  setValues((current) => ({ ...current, isRecoverable: Boolean(checked) }))
                }
              />
              <span>Recoverable Input VAT</span>
            </label>
            <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm">
              <Checkbox
                checked={values.isActive}
                onCheckedChange={(checked) =>
                  setValues((current) => ({ ...current, isActive: Boolean(checked) }))
                }
              />
              <span>Active tax code</span>
            </label>
          </div>
          {serverError && <FormError message={serverError} />}
          <div className="mt-5 flex justify-end gap-2"><Button press variant="ghost" onClick={() => setEditing(undefined)}>Cancel</Button><Button permission={"save"} onClick={save} disabled={pending}>{editing ? "Save changes" : "Create tax code"}</Button></div>
        </DialogContent>
      </DialogRoot>
    </>
  );
}

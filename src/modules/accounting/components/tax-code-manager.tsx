"use client";

import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ChevronDown, Plus } from "lucide-react";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RowActiveMenuItem } from "@/components/batch/row-active-menu-item";
import { ListRowActions } from "@/components/list-row-actions";
import { useActionPermission } from "@/components/permissions-provider";
import { isRowOpenClick } from "@/components/ui/data-table";
import type { BatchActionResult } from "@/modules/shared/batch";
import { useColumns, type PlainColumn } from "@/components/columns-dropdown";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { rateBasisPointsToPercent } from "../calculations/money";
import { deleteTaxCodeAction, saveTaxCodeAction } from "../actions";
import type { getTaxCodeAccounts } from "../services/tax-code-service";
import type { TaxCodeInput } from "../tax-code-input";
import { EXEMPTION_REASON_CODES } from "@/modules/einvoicing/domain/codelists";
import { taxDirectionLabels, vatCategoryLabels, type TaxDirection, type VatCategory } from "@/modules/tax/uae-vat-config";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import { FormError } from "@/components/form-error";
import { Select } from "@/components/ui/select";
import { fieldErrorProps } from "@/lib/form-errors";
import { saveAnswer } from "@/lib/action-result";
import { recordNotice } from "@/lib/saved-notice";
import { useSavedHere } from "@/hooks/use-way-back";
import { ASKED_FIELD } from "@/lib/way-back";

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
  isExport?: boolean;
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
    isExport: Boolean(code.isExport),
    isActive: code.isActive,
  };
}

const EXEMPTION_REASON_OPTIONS = [{ value: "", label: "Not set" }, ...EXEMPTION_REASON_CODES.map((reason) => ({ value: reason.code, label: `${reason.code} — ${reason.name}` }))];

type AccountChoice = { id: string; name: string; fits: boolean };
const wrong = (accounts: AccountChoice[], id: string | null) => accounts.some((account) => account.id === id && !account.fits);
/** The accounts to choose from; one that keeps something else only where the code has it. */
const accountOptions = (accounts: AccountChoice[], currentId: string | null | undefined) => [
  { value: "", label: "Not required for 0%" },
  ...accounts.filter((account) => account.fits || account.id === currentId).map((account) => ({ value: account.id, label: account.name })),
];

function TaxAccount({ accounts, id }: { accounts: AccountChoice[]; id: string | null }) {
  const account = accounts.find((item) => item.id === id);
  if (!account) return "Not required";
  return account.fits ? account.name : <span className="inline-flex items-center gap-1.5">{account.name} <Badge tone="warning">Not a VAT account</Badge></span>;
}

export function TaxCodeManager({
  businessId,
  eInvoicing,
  taxCodes,
  accounts,
}: {
  businessId: string;
  /** Asks for what only e-invoices need. */
  eInvoicing: boolean;
  taxCodes: TaxCodeRow[];
  accounts: ReturnType<typeof getTaxCodeAccounts>;
}) {
  const savedHere = useSavedHere();
  const [editing, setEditing] = useState<TaxCodeRow | null | undefined>(undefined);
  const empty: TaxCodeInput = { name: "", rate: "0", direction: "both", vatCategory: "out_of_scope", salesTaxAccountId: accounts.defaultSalesAccountId, purchaseTaxAccountId: accounts.defaultPurchaseAccountId, isRecoverable: false, isActive: true, exemptionReasonCode: "", isExport: false };
  const [values, setValues] = useState<TaxCodeInput>(empty);
  /** The two accounts are filled in and rarely another: behind More, open where one is wrong. */
  const [showAccounts, setShowAccounts] = useState(false);
  const { ask, dialog: confirmDialog } = useConfirmDialog();
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [serverError, setServerError] = useState("");
  const [pending, setPending] = useState(false);

  const canEdit = useActionPermission("edit");
  // A link that names one code opens it, at the field it asks about.
  const search = useSearchParams();
  const askedCode = search.get("code");
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    const code = canEdit && askedCode ? taxCodes.find((entry) => entry.id === askedCode) : undefined;
    if (!code) return;
    setAsked(true);
    open(code);
  }, [askedCode, canEdit]); // eslint-disable-line react-hooks/exhaustive-deps -- once for the link, not again when the list was read again

  function open(code?: TaxCodeRow) {
    setEditing(code ?? null);
    // A 0% code has no accounts; they are filled in for when it gets a rate.
    setValues(code ? { ...toInput(code), ...(code.rateBasisPoints === 0 ? { salesTaxAccountId: accounts.defaultSalesAccountId, purchaseTaxAccountId: accounts.defaultPurchaseAccountId } : {}) } : empty);
    setShowAccounts(Boolean(code) && (wrong(accounts.sales, code!.salesTaxAccountId) || wrong(accounts.purchases, code!.purchaseTaxAccountId)));
    setErrors({});
    setServerError("");
  }

  /** The row menu's Activate / Deactivate: the dialog's save with only "Active" changed. */
  async function setActive(code: TaxCodeRow, active: boolean): Promise<BatchActionResult> {
    const result = await saveAnswer(saveTaxCodeAction(businessId, code.id, { ...toInput(code), isActive: active }));
    return result.error
      ? { successCount: 0, failedCount: 1, errors: [{ id: code.id, number: code.name, error: result.error }] }
      : { successCount: 1, failedCount: 0, errors: [] };
  }

  async function save() {
    setPending(true);
    const result = await saveAnswer(saveTaxCodeAction(businessId, editing?.id ?? null, values));
    setPending(false);
    setErrors(result.fieldErrors ?? {});
    if (result.error) return setServerError(result.error);
    setEditing(undefined);
    savedHere(recordNotice("Tax code", !editing));
  }

  function remove(code: TaxCodeRow) {
    ask({
      title: `Delete ${code.name}?`,
      confirmLabel: "Delete tax code",
      tone: "danger",
      onConfirm: async () => {
        const result = await saveAnswer(deleteTaxCodeAction(businessId, code.id));
        if (result.error) return void toast.error(result.error);
        savedHere("Tax code deleted");
      },
    });
  }

  const columns = useMemo<PlainColumn<TaxCodeRow>[]>(() => [
    { id: "name", header: "Tax code", enableHiding: false, className: "font-medium", cell: (code) => code.name },
    { id: "rate", header: "Rate", headerClassName: "text-right!", className: "money text-right", cell: (code) => `${rateBasisPointsToPercent(code.rateBasisPoints)}%` },
    { id: "direction", header: "Used for", cell: (code) => taxDirectionLabels[code.direction] },
    { id: "vatCategory", header: "VAT category", cell: (code) => (code.vatCategory ? vatCategoryLabels[code.vatCategory] : <Badge tone="warning">Needs review</Badge>) },
    { id: "isRecoverable", header: "Claimable", cell: (code) => (code.isRecoverable ? "Yes" : "No") },
    { id: "salesTaxAccount", header: "Sales tax account", className: "text-muted-foreground", cell: (code) => <TaxAccount accounts={accounts.sales} id={code.salesTaxAccountId} /> },
    { id: "purchaseTaxAccount", header: "Purchase tax account", className: "text-muted-foreground", cell: (code) => <TaxAccount accounts={accounts.purchases} id={code.purchaseTaxAccountId} /> },
    { id: "status", header: "Status", cell: (code) => <Badge tone={code.isActive ? "success" : "neutral"}>{code.isActive ? "Active" : "Inactive"}</Badge> },
  ], [accounts]);
  const { dropdown, shownColumns } = useColumns({ storageKey: "tax-codes", businessId, columns });

  return (
    <>
      <div className="mb-4 flex justify-end gap-2">{dropdown}<Button permission="edit" onClick={() => open()}><Plus className="size-4" /> New tax code</Button></div>
      <div className="data-panel overflow-x-auto">
        <table className="data-table min-w-table-2xl">
          <thead><tr>{shownColumns.map((column) => <th key={column.id} className={column.headerClassName}>{column.header}</th>)}<th className="w-24"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{taxCodes.map((code) => (
            <tr key={code.id} className={canEdit ? "cursor-pointer" : undefined} onClick={canEdit ? (event) => { if (isRowOpenClick(event)) open(code); } : undefined}>
              {shownColumns.map((column) => <td key={column.id} className={column.className}>{column.cell(code)}</td>)}
              <td className="text-right">
                <ListRowActions
                  name={code.name}
                  onEdit={() => open(code)}
                  onDelete={() => remove(code)}
                  reserveMenuSpace={canEdit}
                  menu={
                    // A code still waiting for its VAT category is activated from the dialog, where the category is chosen.
                    canEdit && code.vatCategory ? (
                      <RowActiveMenuItem id={code.id} active={code.isActive} noun={TAX_CODE_NOUN} setActive={(_ids, active) => setActive(code, active)} />
                    ) : null
                  }
                />
              </td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <DialogRoot open={editing !== undefined} onOpenChange={(isOpen) => !isOpen && setEditing(undefined)}>
        <DialogContent
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            const field = asked ? document.getElementById(search.get(ASKED_FIELD) ?? "") : null;
            setAsked(false);
            if (!field) return;
            event.preventDefault();
            field.focus();
          }}
        >
          <DialogTitle>{editing ? "Edit tax code" : "New tax code"}</DialogTitle>
          <div className="mt-5 space-y-4">
            <div className="space-y-1.5"><Label htmlFor="tax-name" required>Name</Label><Input id="tax-name" value={values.name} onChange={(event) => setValues((current) => ({ ...current, name: event.target.value }))} {...fieldErrorProps("name", errors.name)} />{errors.name && <p className="field-error">{errors.name[0]}</p>}</div>
            <div className="space-y-1.5"><Label htmlFor="tax-rate" required>Rate %</Label><Input id="tax-rate" type="number" value={values.rate} onChange={(event) => setValues((current) => ({ ...current, rate: event.target.value }))} {...fieldErrorProps("rate", errors.rate)} />{errors.rate && <p className="field-error">{errors.rate[0]}</p>}</div>
            <div className="grid gap-4 sm:grid-cols-2"><div className="space-y-1.5"><Label htmlFor="tax-direction">Used for</Label><Select id="tax-direction" ariaLabel="Used for" value={values.direction} onValueChange={(value) => setValues((current) => ({ ...current, direction: value as TaxDirection }))} options={DIRECTION_OPTIONS} /></div><div className="space-y-1.5"><Label htmlFor="vat-category" required>VAT category</Label><Select id="vat-category" ariaLabel="VAT category" value={values.vatCategory} onValueChange={(value) => setValues((current) => ({ ...current, vatCategory: value as VatCategory, ...(value === "reverse_charge" || value === "import" ? { direction: "purchases" as TaxDirection } : {}) }))} options={VAT_CATEGORY_OPTIONS} /></div></div>
            {values.vatCategory === "exempt" && eInvoicing && <div className="space-y-1.5"><Label htmlFor="exemption-reason">Why it is exempt</Label><Select id="exemption-reason" ariaLabel="Why it is exempt" value={values.exemptionReasonCode ?? ""} onValueChange={(value) => setValues((current) => ({ ...current, exemptionReasonCode: value as TaxCodeInput["exemptionReasonCode"] }))} options={EXEMPTION_REASON_OPTIONS} />{!values.exemptionReasonCode && <p className="text-xs text-warning">Needed for e-invoices.</p>}</div>}
            {values.vatCategory === "zero_rated" && values.direction !== "purchases" && (
              <CheckboxField
                className="min-h-9 items-center"
                checked={Boolean(values.isExport)}
                onCheckedChange={(checked) => setValues((current) => ({ ...current, isExport: Boolean(checked) }))}
                label="Export"
              />
            )}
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
            <Button press variant="ghost" size="sm" className="-ml-2 gap-1" aria-expanded={showAccounts} onClick={() => setShowAccounts((shown) => !shown)}>More <ChevronDown className={cn("size-4 transition-transform", showAccounts && "rotate-180")} /></Button>
            {showAccounts && <>
            <div className="space-y-1.5"><Label htmlFor="tax-account">Sales tax account</Label><Select searchable id="tax-account" ariaLabel="Sales tax account" value={values.salesTaxAccountId} onValueChange={(value) => setValues((current) => ({ ...current, salesTaxAccountId: value }))} options={accountOptions(accounts.sales, editing?.salesTaxAccountId)} /></div>
            <div className="space-y-1.5"><Label htmlFor="purchase-tax-account">Purchase tax account</Label><Select searchable id="purchase-tax-account" ariaLabel="Purchase tax account" value={values.purchaseTaxAccountId} onValueChange={(value) => setValues((current) => ({ ...current, purchaseTaxAccountId: value }))} options={accountOptions(accounts.purchases, editing?.purchaseTaxAccountId)} /></div>
            </>}
          </div>
          {serverError && <FormError message={serverError} />}
          <div className="mt-5 flex justify-end gap-2"><Button press variant="ghost" onClick={() => setEditing(undefined)}>Cancel</Button><Button permission={"save"} onClick={save} disabled={pending}>{editing ? "Save changes" : "Create tax code"}</Button></div>
        </DialogContent>
      </DialogRoot>
      {confirmDialog}
    </>
  );
}

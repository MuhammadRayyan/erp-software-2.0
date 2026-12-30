"use client";

import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp } from "lucide-react";
import type { SimpleListFilter } from "@/components/simple-list";
import { Badge } from "@/components/ui/badge";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { FormField } from "@/components/ui/form-field";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { useUrlListState } from "@/hooks/use-url-list-state";
import { toast } from "@/lib/toast";
import { deletePayslipItemAction, movePayslipItemAction, savePayslipItemAction, setPayslipItemsActiveAction } from "../actions/payroll-actions";
import { leastOvertimeRate, rateOf, rateText } from "../overtime";
import { canChangeMonthly } from "../payroll-input";
import type { PayslipItemRecord } from "../services/payslip-item-service";
import { PayrollSetupTable } from "./payroll-setup-table";
import { saveAnswer } from "@/lib/action-result";

type Type = PayslipItemRecord["type"];
type Draft = {
  name: string; type: Type; accountId: string; isVariable: boolean; kind: PayslipItemRecord["kind"];
  /** Of overtime, as typed: "1.25". */
  rate: string;
  id: string;
  /** Until the owner picks an account, the suggested one follows the type. */
  accountChosen: boolean;
};
type Cell = { row: { original: PayslipItemRecord } };

const TYPES = [{ value: "earnings", label: "Earning" }, { value: "deduction", label: "Deduction" }];
const typeLabel = (item: PayslipItemRecord) => (item.type === "earnings" ? "Earning" : "Deduction");
const variableLabel = (item: PayslipItemRecord) => (item.isVariable ? "Yes" : "—");
const searchText = (item: PayslipItemRecord) => `${item.name} ${item.accountName}`;
const FILTERS: SimpleListFilter<PayslipItemRecord>[] = [{ key: "type", label: "Type", all: "All types", options: TYPES, matches: (item, value) => item.type === value }];
const COLUMNS = [
  { id: "type", accessorFn: typeLabel, header: "Type", cell: ({ row: { original: item } }: Cell) => <Badge tone={item.type === "earnings" ? "success" : "warning"}>{typeLabel(item)}</Badge> },
  { accessorKey: "accountName", header: "Account" },
  { id: "variable", accessorFn: variableLabel, header: "Changes monthly", cell: ({ row: { original: item } }: Cell) => <span className={item.isVariable ? undefined : "text-muted-foreground"}>{variableLabel(item)}</span> },
];

export function PayslipItemManager({ businessId, items, accounts, suggestedAccounts, serverSnapshot }: {
  businessId: string;
  items: PayslipItemRecord[];
  accounts: { id: string; name: string }[];
  suggestedAccounts: Record<Type, string>;
  serverSnapshot?: ColumnVisibility;
}) {
  const router = useRouter();
  const { state } = useUrlListState();
  // Moving swaps an item with its neighbour, which must be the one shown next to it.
  const inOrder = !state.sort && !state.q && !state.status;

  async function move(item: PayslipItemRecord, direction: "up" | "down") {
    const result = await saveAnswer(movePayslipItemAction(businessId, item.id, direction));
    if (result.error) return toast.error(result.error);
    router.refresh();
  }

  return (
    <PayrollSetupTable<PayslipItemRecord, Draft>
      businessId={businessId}
      title="Payslip items"
      storageKey="payroll-items"
      serverSnapshot={serverSnapshot}
      noun={{ one: "payslip item", many: "payslip items" }}
      rows={items}
      columns={COLUMNS}
      searchText={searchText}
      filters={FILTERS}
      csv={[{ header: "Type", accessorFn: typeLabel }, { header: "Account", accessorKey: "accountName" }, { header: "Changes monthly", accessorFn: (item) => (item.isVariable ? "Yes" : "No") }]}
      minWidth="min-w-table-md"
      menu={(item) => {
        if (!inOrder) return null;
        const side = items.filter((other) => other.type === item.type);
        return (
          <>
            <DropdownMenuItem disabled={side[0].id === item.id} onSelect={() => void move(item, "up")}><ArrowUp className="size-4 text-muted-foreground" /> Move up</DropdownMenuItem>
            <DropdownMenuItem disabled={side.at(-1)!.id === item.id} onSelect={() => void move(item, "down")}><ArrowDown className="size-4 text-muted-foreground" /> Move down</DropdownMenuItem>
          </>
        );
      }}
      editor={{
        empty: () => ({ name: "", type: "earnings", accountId: suggestedAccounts.earnings, isVariable: false, kind: null, rate: "", id: "", accountChosen: false }),
        fromItem: (item) => ({ name: item.name, type: item.type, accountId: item.accountId, isVariable: item.isVariable, kind: item.kind, rate: item.rateBasisPoints ? rateText(item.rateBasisPoints) : "", id: item.id, accountChosen: true }),
        render: (draft, setDraft) => (
          <>
            <FormField label="Name" htmlFor="payslip-item-name" required>
              <Input id="payslip-item-name" autoFocus value={draft.name} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} />
            </FormField>
            <FormField label="Type" htmlFor="payslip-item-type" required>
              <Select id="payslip-item-type" value={draft.type} disabled={Boolean(draft.kind)} onValueChange={(type) => setDraft((current) => ({ ...current, type: type as Type, ...(current.accountChosen ? {} : { accountId: suggestedAccounts[type as Type] }) }))} options={TYPES} />
            </FormField>
            <FormField label="Account" htmlFor="payslip-item-account" required>
              <Select id="payslip-item-account" searchable value={draft.accountId} onValueChange={(accountId) => setDraft((current) => ({ ...current, accountId, accountChosen: true }))}
                options={accounts.map((account) => ({ value: account.id, label: account.name }))} />
            </FormField>
            {draft.kind === "overtime" && (
              <FormField label="Times the basic hour" htmlFor="payslip-item-rate" required hint={`Labour Law, Article 19: at least ${rateText(leastOvertimeRate(draft.id))}`} className="max-w-xs">
                <Input id="payslip-item-rate" inputMode="decimal" className="tabular w-24" value={draft.rate} onChange={(event) => setDraft((current) => ({ ...current, rate: event.target.value }))} />
              </FormField>
            )}
            {canChangeMonthly(draft.kind) && (
              <div className="flex items-center gap-1.5">
                <CheckboxField checked={draft.isVariable} onCheckedChange={(checked) => setDraft((current) => ({ ...current, isVariable: checked === true }))} label="Changes monthly" />
                <InfoTip label="About items that change monthly">You type the amount for each month, and it counts as variable pay in the WPS file. Overtime and bonuses are like this; a housing allowance is not.</InfoTip>
              </div>
            )}
          </>
        ),
        validate: (draft) => (!draft.name.trim() ? "Enter a name" : !draft.accountId ? "Choose an account" : draft.kind === "overtime" && rateOf(draft.rate) === null ? "Enter a rate, such as 1.25" : undefined),
        save: ({ name, type, accountId, isVariable, rate }, id) => savePayslipItemAction(businessId, { id: id ?? undefined, name, type, accountId, isVariable, rateBasisPoints: rateOf(rate) ?? undefined }),
      }}
      setActive={(ids, active) => setPayslipItemsActiveAction(businessId, ids, active)}
      remove={(item) => deletePayslipItemAction(businessId, item.id)}
      canRemove={(item) => !item.kind}
    />
  );
}

"use client";

import { Badge } from "@/components/ui/badge";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { FormField } from "@/components/ui/form-field";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { SettingsListManager } from "@/components/settings-list-manager";
import { deletePayslipItemAction, movePayslipItemAction, savePayslipItemAction, setPayslipItemsActiveAction } from "../actions/payroll-actions";
import type { PayslipItemRecord } from "../services/payslip-item-service";

type Draft = { name: string; type: "earnings" | "deduction"; accountId: string; isVariable: boolean; builtIn: boolean };

export function PayslipItemManager({ businessId, items, accounts, defaultAccountId }: {
  businessId: string;
  items: PayslipItemRecord[];
  accounts: { id: string; name: string }[];
  defaultAccountId: string;
}) {
  return (
    <SettingsListManager<PayslipItemRecord, Draft>
      items={items}
      getId={(item) => item.id}
      getName={(item) => item.name}
      noun={{ one: "payslip item", many: "payslip items" }}
      row={(item) => ({
        title: item.name,
        description: item.accountName,
        badges: (
          <>
            <Badge tone={item.type === "earnings" ? "success" : "warning"} className="text-xs">{item.type === "earnings" ? "Earning" : "Deduction"}</Badge>
            {item.isVariable && <Badge tone="info" className="text-xs">Changes monthly</Badge>}
          </>
        ),
      })}
      editor={{
        empty: () => ({ name: "", type: "earnings", accountId: defaultAccountId, isVariable: false, builtIn: false }),
        fromItem: (item) => ({ name: item.name, type: item.type, accountId: item.accountId, isVariable: item.isVariable, builtIn: Boolean(item.kind) }),
        render: (draft, setDraft) => (
          <>
            <FormField label="Name" htmlFor="payslip-item-name" required>
              <Input id="payslip-item-name" autoFocus value={draft.name} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} />
            </FormField>
            <FormField label="Type" htmlFor="payslip-item-type" required>
              <Select id="payslip-item-type" value={draft.type} disabled={draft.builtIn} onValueChange={(type) => setDraft((current) => ({ ...current, type: type as Draft["type"] }))}
                options={[{ value: "earnings", label: "Earning" }, { value: "deduction", label: "Deduction" }]} />
            </FormField>
            <FormField label="Account" htmlFor="payslip-item-account" required>
              <Select id="payslip-item-account" searchable value={draft.accountId} onValueChange={(accountId) => setDraft((current) => ({ ...current, accountId }))}
                options={accounts.map((account) => ({ value: account.id, label: account.name }))} />
            </FormField>
            <div className="flex items-center gap-1.5">
              <CheckboxField checked={draft.isVariable} onCheckedChange={(checked) => setDraft((current) => ({ ...current, isVariable: checked === true }))} label="Changes every month" />
              <InfoTip label="About items that change every month">It gets its own column in the pay run, and counts as variable pay in the WPS file. Overtime and bonuses are like this; a housing allowance is not.</InfoTip>
            </div>
          </>
        ),
        validate: (draft) => (!draft.name.trim() ? "Enter a name" : !draft.accountId ? "Choose an account" : undefined),
        save: ({ name, type, accountId, isVariable }, id) => savePayslipItemAction(businessId, { id: id ?? undefined, name, type, accountId, isVariable }),
      }}
      isActive={(item) => item.isActive}
      setActive={(ids, active) => setPayslipItemsActiveAction(businessId, ids, active)}
      move={(item, direction) => movePayslipItemAction(businessId, item.id, direction)}
      remove={{ run: (item) => deletePayslipItemAction(businessId, item.id), description: () => "This can't be undone." }}
    />
  );
}

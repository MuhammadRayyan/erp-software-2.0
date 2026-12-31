"use client";

import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";

export type PayBack = { date: string; bankAccountId: string };

/** When and through which account money goes back to a customer, or comes back from a supplier. */
export function PayBackFields({ side, id, accounts, value, onChange }: {
  side: "customer" | "supplier";
  id: string;
  accounts: readonly { id: string; name: string }[];
  value: PayBack;
  onChange: (value: PayBack) => void;
}) {
  const label = side === "customer" ? "Paid from" : "Paid into";
  return (
    <>
      <FormField label="Date" htmlFor={`${id}-date`} required>
        <Input id={`${id}-date`} type="date" value={value.date} onChange={(event) => onChange({ ...value, date: event.target.value })} required />
      </FormField>
      <FormField label={label} htmlFor={`${id}-account`} required>
        <Select searchable id={`${id}-account`} ariaLabel={label} value={value.bankAccountId} onValueChange={(bankAccountId) => onChange({ ...value, bankAccountId })} options={accounts.map((account) => ({ value: account.id, label: account.name }))} />
      </FormField>
    </>
  );
}

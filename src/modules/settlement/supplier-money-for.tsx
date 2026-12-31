"use client";

import { useEffect, useState } from "react";
import { FormError } from "@/components/form-error";
import { FIELD_WIDTH, FormField } from "@/components/ui/form-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { formatDate, formatMoney } from "@/core/format";
import { getSupplierMoneyOptionsAction } from "./refund-actions";
import type { SupplierMoneyOptions } from "./supplier-receipt-service";

export type MoneyFor = { for: "invoice"; documentId: string } | { for: "other"; accountId: string };

/** What the money is for that a supplier sends beyond what he owes. Loads his paid invoices when it is asked. */
export function SupplierMoneyFor({ businessId, partyId, currencyCode, minor, value, onChange }: {
  businessId: string;
  partyId: string;
  currencyCode: string;
  minor: number;
  value: MoneyFor;
  onChange: (value: MoneyFor) => void;
}) {
  const [loaded, setLoaded] = useState<{ options?: SupplierMoneyOptions; error?: string }>({});
  useEffect(() => {
    let current = true;
    void getSupplierMoneyOptionsAction(businessId, partyId, currencyCode).then((answer) => {
      if (!current) return;
      setLoaded(answer);
      onChange(answer.options && !answer.options.invoices.length ? { for: "other", accountId: "" } : { for: "invoice", documentId: "" });
    });
    return () => { current = false; };
    // Asked once for each supplier and currency (its key).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const { options, error } = loaded;
  if (error) return <FormError message={error} />;
  if (!options) return null;
  // An invoice that has less left than came back can't be what it is for.
  const invoices = options.invoices.filter((invoice) => invoice.leftMinor >= minor);
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <p className="text-sm font-medium" role="status">What is the <span className="money">{formatMoney(minor, currencyCode)}</span> for?</p>
        <SegmentedControl ariaLabel="What is it for?" size="md" value={value.for} onValueChange={(kind) => onChange(kind === "invoice" ? { for: "invoice", documentId: "" } : { for: "other", accountId: "" })} options={[
          { value: "invoice", label: "Goods back or a lower price" },
          ...(options.accounts.length ? [{ value: "other" as const, label: "Something else" }] : []),
        ]} />
      </div>
      {value.for === "invoice" ? (
        <FormField label="Purchase invoice" htmlFor="money-for-invoice" required className={FIELD_WIDTH.md}>
          <Select searchable id="money-for-invoice" ariaLabel="Purchase invoice" value={value.documentId} onValueChange={(documentId) => onChange({ for: "invoice", documentId })}
            options={invoices.map((invoice) => ({ value: invoice.id, label: `${invoice.number} · ${formatDate(invoice.date)} · ${formatMoney(invoice.leftMinor, currencyCode)}` }))} />
          {!invoices.length && <p className="text-xs text-muted-foreground">No paid invoice of this supplier is that high.</p>}
        </FormField>
      ) : (
        <FormField label="Account" htmlFor="money-for-account" required className={FIELD_WIDTH.md}>
          <Select searchable id="money-for-account" ariaLabel="Account" value={value.accountId} onValueChange={(accountId) => onChange({ for: "other", accountId })} options={options.accounts.map((account) => ({ value: account.id, label: account.name }))} />
        </FormField>
      )}
    </div>
  );
}

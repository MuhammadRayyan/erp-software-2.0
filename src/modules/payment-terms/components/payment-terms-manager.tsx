"use client";

import { SettingsListManager } from "@/components/settings-list-manager";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { PaymentTerm } from "../payment-terms-service";
import { createPaymentTermAction, deletePaymentTermAction, setDefaultPaymentTermAction, updatePaymentTermAction } from "../actions";

type TermType = "days_after_invoice" | "end_of_month";
type Draft = { name: string; days: string; termType: TermType; isDefault: boolean };

const TERM_TYPES: { value: TermType; label: string }[] = [
  { value: "days_after_invoice", label: "Days after invoice" },
  { value: "end_of_month", label: "End of month" },
];

function describeTerm(term: PaymentTerm): string {
  return term.is_eom === 1
    ? `End of month${term.days > 0 ? ` + ${term.days} days` : ""}`
    : `${term.days} days from invoice date`;
}

/** Settings → Document defaults → Payment terms. */
export function PaymentTermsManager({ businessId, terms }: { businessId: string; terms: PaymentTerm[] }) {
  return (
    <SettingsListManager<PaymentTerm, Draft>
      items={terms}
      getId={(term) => term.id}
      getName={(term) => term.name}
      noun={{ one: "payment term", many: "payment terms" }}
      row={(term) => ({ title: term.name, description: describeTerm(term) })}
      isDefault={(term) => term.is_default === 1}
      makeDefault={(term) => setDefaultPaymentTermAction(businessId, term.id)}
      remove={{
        can: (term) => term.is_default !== 1,
        run: (term) => deletePaymentTermAction(businessId, term.id),
        description: () => "Customers and documents that use it keep their stored days.",
      }}
      editor={{
        empty: () => ({ name: "", days: "30", termType: "days_after_invoice", isDefault: false }),
        fromItem: (term) => ({
          name: term.name,
          days: String(term.days),
          termType: term.is_eom === 1 ? "end_of_month" : "days_after_invoice",
          isDefault: term.is_default === 1,
        }),
        validate: (draft) => {
          if (!draft.name.trim()) return "Enter a name.";
          const days = Number(draft.days);
          return Number.isInteger(days) && days >= 0 ? undefined : "Days must be a whole number.";
        },
        save: (draft, id) => {
          const input = {
            name: draft.name,
            days_count: Number(draft.days),
            term_type: draft.termType,
            is_default: draft.isDefault,
          };
          return id ? updatePaymentTermAction(businessId, id, input) : createPaymentTermAction(businessId, input);
        },
        render: (draft, setDraft) => (
          <>
            <FormField label="Name" htmlFor="termName" required>
              <Input id="termName" value={draft.name} maxLength={100} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} />
            </FormField>
            <SegmentedControl
              options={TERM_TYPES}
              value={draft.termType}
              onValueChange={(termType) => setDraft((current) => ({ ...current, termType }))}
              ariaLabel="Due date"
            />
            <FormField label={draft.termType === "end_of_month" ? "Extra days" : "Days"} htmlFor="daysCount">
              <Input
                id="daysCount"
                type="number"
                inputMode="numeric"
                value={draft.days}
                onChange={(event) => setDraft((current) => ({ ...current, days: event.target.value }))}
                className="w-32"
              />
            </FormField>
          </>
        ),
      }}
    />
  );
}

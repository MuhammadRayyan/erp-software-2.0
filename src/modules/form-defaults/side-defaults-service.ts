import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { getBusinessDb } from "@/core/db/business";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { getFormDefaults, storeFormDefaults, whatChangedInDefaults, FORM_LABELS, type FormDefaultValues, type FormType } from "./form-defaults-service";
import type { DefaultsSide, SideDefaultsInput } from "./form-defaults-input";

/**
 * Settings → Defaults has one block for sales and one for purchases. What is
 * set there goes to every document of that side; they are still stored per
 * document, because each form reads its own.
 */
const FORMS: Record<DefaultsSide, { priced: FormType[]; withAccount: FormType[]; withTerm: FormType; withNotes: Partial<Record<"notes" | "stockNotes", FormType>>; account: "defaultSalesAccountId" | "defaultExpenseAccountId" }> = {
  sales: {
    priced: ["sales-invoice", "sales-quote", "sales-order", "sales-credit-note"],
    withAccount: ["sales-invoice", "sales-credit-note"],
    withTerm: "sales-invoice",
    withNotes: { notes: "delivery-note" },
    account: "defaultSalesAccountId",
  },
  purchases: {
    priced: ["purchase-invoice", "purchase-quote", "purchase-order", "debit-note"],
    withAccount: ["purchase-invoice", "debit-note"],
    withTerm: "purchase-invoice",
    withNotes: { notes: "goods-receipt", stockNotes: "stock-adjustment" },
    account: "defaultExpenseAccountId",
  },
};

export const PURCHASES_WITH_PRICES: readonly FormType[] = FORMS.purchases.priced;

export type SideDefaults = Required<SideDefaultsInput> & {
  /** Older setting: a number of days instead of a payment term. */
  paymentTermDays: number | null;
  /** The documents that have something else than shown, by name: set one by one before there was one block for all. */
  differs: Record<"amountsIncludeTax" | "taxCodeId" | "accountId", string[]>;
};

export function getSideDefaults(businessId: string, userId: string, side: DefaultsSide): SideDefaults {
  const forms = FORMS[side];
  const of = new Map<FormType, FormDefaultValues>([...forms.priced, ...Object.values(forms.withNotes)].map((form) => [form, getFormDefaults(businessId, userId, form)]));
  const lead = of.get(forms.withTerm)!;
  const others = (among: FormType[], key: keyof FormDefaultValues) =>
    among.filter((form) => (of.get(form)![key] || undefined) !== (lead[key] || undefined)).map((form) => FORM_LABELS[form]);
  return {
    amountsIncludeTax: lead.amountsIncludeTax ?? true,
    taxCodeId: lead.defaultTaxCodeId ?? "",
    accountId: lead[forms.account] ?? "",
    paymentTermId: lead.defaultPaymentTermId ?? "",
    paymentTermDays: lead.defaultPaymentTermId ? null : (lead.defaultPaymentTermsDays ?? null),
    notes: of.get(forms.withNotes.notes!)!.defaultNotes ?? "",
    stockNotes: forms.withNotes.stockNotes ? (of.get(forms.withNotes.stockNotes)!.defaultNotes ?? "") : "",
    differs: {
      amountsIncludeTax: others(forms.priced, "amountsIncludeTax"),
      taxCodeId: others(forms.priced, "defaultTaxCodeId"),
      accountId: others(forms.withAccount, forms.account),
    },
  };
}

/** Saves what is given, on every document of the side that has it. The rest keeps what it has. */
export function saveSideDefaults(businessId: string, userId: string, side: DefaultsSide, input: SideDefaultsInput) {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const forms = FORMS[side];
  const patches = new Map<FormType, FormDefaultValues>();
  const patch = (among: FormType[], values: FormDefaultValues) => among.forEach((form) => patches.set(form, { ...patches.get(form), ...values }));
  if (input.amountsIncludeTax !== undefined) patch(forms.priced, { amountsIncludeTax: input.amountsIncludeTax });
  if (input.taxCodeId !== undefined) patch(forms.priced, { defaultTaxCodeId: input.taxCodeId || undefined });
  if (input.accountId !== undefined) patch(forms.withAccount, { [forms.account]: input.accountId || undefined });
  if (input.paymentTermId !== undefined) patch([forms.withTerm], { defaultPaymentTermId: input.paymentTermId || undefined, defaultPaymentTermsDays: undefined });
  for (const key of ["notes", "stockNotes"] as const) {
    const form = forms.withNotes[key];
    if (form && input[key] !== undefined) patch([form], { defaultNotes: input[key] });
  }

  sqlite.transaction(() => {
    const changes = new Set<string>();
    for (const [form, values] of patches) {
      const before = getFormDefaults(businessId, userId, form);
      const after = { ...before, ...values };
      const changed = whatChangedInDefaults(sqlite, before, after);
      if (!changed) continue;
      storeFormDefaults(sqlite, form, after);
      changes.add(form === forms.withNotes.notes || form === forms.withNotes.stockNotes ? `${FORM_LABELS[form]}: ${changed}` : changed);
    }
    if (!changes.size) return;
    recordActivity(businessId, {
      userId, action: "settings_changed", entityType: "settings", entityId: `form-defaults-${side}`,
      summary: `Defaults for ${side}: ${[...changes].join(", ")}`, details: { area: "form-defaults", side, ...input }, sqlite,
    });
  })();
}

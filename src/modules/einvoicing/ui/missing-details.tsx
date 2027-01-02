"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Circle } from "lucide-react";
import { DetourLink } from "@/components/detour-link";
import { useActionPermission, useMayOpen } from "@/components/permissions-provider";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/cn";
import { saveAnswer } from "@/lib/action-result";
import { toast } from "@/lib/toast";
import type { Detour } from "@/lib/way-back";
import type { CustomerDetails } from "@/modules/customers/customer-input";
import { completeCustomerAction, privatePersonAction } from "@/modules/einvoicing/actions";
import type { MissingFrom } from "@/modules/einvoicing/readiness/missing";
import { emirateLabels, emirates } from "@/modules/tax/uae-vat-config";
import { FIELD_OF_RULE, FIX_ACTION, fixHref } from "./fix-href";

export type EInvoiceSource = { type: "sales_invoice" | "sales_credit_note"; id: string };

const LINK = "font-medium text-primary hover:underline";

/** Beside a missing TRN: a private person gets no e-invoice, so nothing is missing any more. */
function PrivatePerson({ businessId, customerId, source, onDone, asButton }: { businessId: string; customerId: string; source: EInvoiceSource | null; onDone?: () => void; asButton?: boolean }) {
  const router = useRouter();
  const mayEdit = useActionPermission("edit", "sales");
  const [pending, setPending] = useState(false);
  if (!mayEdit) return null;
  async function set() {
    setPending(true);
    const result = await saveAnswer(privatePersonAction(businessId, customerId, source));
    setPending(false);
    if (result.error) return void toast.error(result.error);
    toast.success(result.message ?? "");
    if (onDone) onDone();
    else router.refresh();
  }
  return asButton
    ? <Button press size="sm" variant="secondary" loading={pending} onClick={set}>Private person</Button>
    : <button type="button" disabled={pending} onClick={set} className={LINK}>Private person</button>;
}

/** What an e-invoice lacks as running text, each with its link ("The customer's TRN and address are missing. Edit customer"). */
export function MissingDetailsLine({ businessId, missing, editHref = "", back = "save", source = null, onPrivate, label = "E-invoice: ", className }: {
  businessId: string;
  missing: MissingFrom[];
  /** The document itself; "" where one stands on its form. */
  editHref?: string;
  back?: Detour;
  source?: EInvoiceSource | null;
  onPrivate?: () => void;
  label?: string;
  className?: string;
}) {
  const mayOpen = useMayOpen();
  if (!missing.length) return null;
  return (
    <p role="status" className={cn("text-xs text-muted-foreground", className)}>
      {label}
      {missing.map(({ key, fix, ruleId, sentences, mayBePrivate }, index) => {
        const href = fixHref(businessId, fix, editHref, ruleId);
        return (
          <span key={key} className={index ? "block" : undefined}>
            {sentences.join(" ")}{" "}
            {href && mayOpen(href) ? <><DetourLink back={back} href={href} className={LINK}>{FIX_ACTION[fix.target]}</DetourLink>{" "}</> : null}
            {mayBePrivate && fix.id ? <>{"· "}<PrivatePerson businessId={businessId} customerId={fix.id} source={source} onDone={onPrivate} />{" "}</> : null}
          </span>
        );
      })}
    </p>
  );
}

type Detail = keyof CustomerDetails;
const DETAILS: { field: Detail; label: string }[] = [
  { field: "trn", label: "TRN" },
  { field: "addressLine1", label: "Address line 1" },
  { field: "city", label: "City" },
  { field: "countrySubdivision", label: "Emirate" },
];
const EMIRATES = [{ value: "", label: "" }, ...emirates.map((emirate) => ({ value: emirate, label: emirateLabels[emirate] }))];

/** The details of the customer that can be typed right here; null when something else is needed too. */
function typedHere({ fix, empty, wrong, mayBePrivate }: MissingFrom): typeof DETAILS | null {
  if (fix.target !== "customer" || !fix.id || wrong) return null;
  const fields = empty.map((rule) => FIELD_OF_RULE[rule]);
  // A state abroad is free text, and he has other details to give: that is his page.
  if (empty.includes("BUYER_SUBDIVISION") || (fields.includes("trn") && !mayBePrivate) || !fields.every((field) => DETAILS.some((detail) => detail.field === field))) return null;
  return DETAILS.filter((detail) => fields.includes(detail.field));
}

function CustomerDetailsForm({ businessId, customerId, fields, source }: { businessId: string; customerId: string; fields: typeof DETAILS; source: EInvoiceSource }) {
  const router = useRouter();
  const [values, setValues] = useState<CustomerDetails>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const set = (field: Detail) => (value: string) => setValues((current) => ({ ...current, [field]: value }));
  async function save(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    setError("");
    const result = await saveAnswer(completeCustomerAction(businessId, customerId, values, source));
    setPending(false);
    if (result.error) return setError(result.error);
    toast.success(result.message ?? "");
    router.refresh();
  }
  return (
    <form onSubmit={save} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        {fields.map(({ field, label }) => (
          <FormField key={field} label={label} htmlFor={`customer-${field}`}>
            {field === "countrySubdivision"
              ? <Select id={`customer-${field}`} ariaLabel={label} value={values[field] ?? ""} onValueChange={set(field)} options={EMIRATES} />
              : <Input id={`customer-${field}`} inputMode={field === "trn" ? "numeric" : undefined} value={values[field] ?? ""} onChange={(event) => set(field)(event.target.value)} />}
          </FormField>
        ))}
      </div>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      <Button type="submit" size="sm" loading={pending} disabled={!Object.values(values).some((value) => value?.trim())}>Save</Button>
    </form>
  );
}

const STEPS = [
  { label: "Your company", targets: ["business-profile", "tax-settings", "einvoice-settings"] },
  { label: "Customer", targets: ["customer"] },
  { label: "Lines", targets: ["item", "tax-code", "unit"] },
  { label: "Payment", targets: ["document", "bank-account"] },
] as const;

/**
 * The card on the E-invoice tab: what it takes, ticked where it is there. Of
 * the customer the missing fields themselves; of the rest what is missing and
 * the button that opens its place.
 */
export function EInvoiceSteps({ businessId, missing, editHref, source }: { businessId: string; missing: MissingFrom[]; editHref: string; source: EInvoiceSource }) {
  const mayOpen = useMayOpen();
  const mayEditCustomer = useActionPermission("edit", "sales");
  return (
    <ul className="divide-y divide-border">
      {STEPS.map(({ label, targets }) => {
        const open = missing.filter(({ fix }) => (targets as readonly string[]).includes(fix.target));
        // A credit note is never paid, and an invoice can lack something else of its own.
        const own = label === "Payment" && (source.type === "sales_credit_note" || open.some(({ ruleId }) => !ruleId.startsWith("PAYMENT_")));
        if (own && !open.length) return null;
        const name = own ? (source.type === "sales_credit_note" ? "This credit note" : "This invoice") : label;
        return (
          <li key={label} className="flex gap-3 py-3 text-sm first:pt-0 last:pb-0">
            {open.length ? <Circle className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="Missing" /> : <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-label="Complete" />}
            <div className="min-w-0 flex-1 space-y-3">
              <p className="font-medium">{name}</p>
              {open.map((entry) => {
                const { key, fix, ruleId, sentences, mayBePrivate } = entry;
                const href = fixHref(businessId, fix, editHref, ruleId);
                const here = mayEditCustomer ? typedHere(entry) : null;
                return (
                  <div key={key} className="space-y-3">
                    {here ? <CustomerDetailsForm businessId={businessId} customerId={fix.id!} fields={here} source={source} /> : sentences.map((sentence) => <p key={sentence}>{sentence}</p>)}
                    <div className="flex flex-wrap items-center gap-2">
                      {/* The document itself is posted by now, so changing it takes the right to post too. */}
                      {mayOpen(href) && (
                        <Button asChild size="sm" variant="secondary" permission={fix.target === "document" ? ["edit", "post"] : undefined}>
                          <DetourLink href={href}>{FIX_ACTION[fix.target]}</DetourLink>
                        </Button>
                      )}
                      {mayBePrivate && fix.id && <PrivatePerson businessId={businessId} customerId={fix.id} source={source} asButton />}
                      {mayBePrivate && <span className="text-xs text-muted-foreground">Not registered for VAT? The TIN is enough.</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

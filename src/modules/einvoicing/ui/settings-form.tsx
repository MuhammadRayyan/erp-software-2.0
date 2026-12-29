"use client";

import { DetourLink } from "@/components/detour-link";
import Link from "@/components/ui/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { cn } from "@/lib/cn";
import { fixHref } from "@/modules/einvoicing/ui/fix-href";
import { FormError } from "@/components/form-error";
import type { EInvoiceDisplayStatus } from "@/modules/einvoicing/domain/status";
import { EINVOICE_STATUS_LABEL } from "@/modules/einvoicing/ui/status";
import { SaveBar } from "@/components/ui/save-bar";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { useUnfinished } from "@/hooks/use-unfinished";
import { useSavedHere } from "@/hooks/use-way-back";
import { CHANGES_SAVED } from "@/lib/saved-notice";
import { PAYMENT_MEANS_CODES } from "@/modules/einvoicing/domain/codelists";
import { LEGAL_REGISTRATION_TYPES } from "@/modules/einvoicing/domain/codelists/registration-types";
import { CURRENT_PINT_AE_VERSION } from "@/modules/einvoicing/pint-ae/versions";
import type { CanonicalParty } from "@/modules/einvoicing/domain/canonical";
import type { ReadinessIssue } from "@/modules/einvoicing/readiness/rules";
import { saveEInvoiceSettingsAction } from "@/modules/einvoicing/actions";
import { Callout } from "@/components/ui/callout";
import { InfoTip } from "@/components/ui/info-tip";
import { saveAnswer } from "@/lib/action-result";

type Values = {
  enabled: boolean;
  aspEnvironment: "disabled" | "mock";
  submissionMode: "manual" | "auto_on_post";
  startDate: string;
  mockScenario: string;
  legalRegistrationType: string;
  legalRegistrationAuthority: string;
  defaultPaymentMeansCode: string;
  defaultPaymentBankAccountId: string;
  endpointIdentifier: string;
  sellerTin: string;
};

const SELLER_TYPES = LEGAL_REGISTRATION_TYPES.filter((type) => (type.parties as readonly string[]).includes("seller"));

const SENDING_OPTIONS = [
  { value: "auto_on_post", label: "Send when I post" },
  { value: "manual", label: "I’ll press Send" },
] as const;
const REGISTRATION_TYPE_OPTIONS = [{ value: "", label: "Choose…" }, ...SELLER_TYPES.map((type) => ({ value: type.code, label: type.name }))];
const PAYMENT_MEANS_OPTIONS = [{ value: "", label: "None" }, ...PAYMENT_MEANS_CODES.map((means) => ({ value: means.code, label: means.name }))];

/** What is missing and fixed in one place, with the way there. */
function Missing({ messages, href }: { messages: string[]; href?: string }) {
  return (
    <li className="flex items-center justify-between gap-3 px-3 py-2">
      <span className="text-warning">{messages.map((message) => <span key={message} className="block">{message}</span>)}</span>
      {href && <Button asChild size="sm" variant="secondary">{href.startsWith("#") ? <a href={href}>Fix</a> : <DetourLink back="resume" href={href}>Fix</DetourLink>}</Button>}
    </li>
  );
}

/** One numbered step of the setup, ticked once nothing in it is missing. */
function Step({ number, title, done, children }: { number: number; title: string; done: boolean; children: ReactNode }) {
  return (
    <section className="space-y-4 rounded-lg border border-border bg-surface-raised p-4">
      <h2 className="flex items-center gap-2.5 text-sm font-semibold">
        <span className={cn("grid size-6 place-items-center rounded-full text-xs", done ? "bg-success/15 text-success" : "bg-surface-muted text-muted-foreground")}>
          {done ? <Check className="size-3.5" aria-label="Done" /> : number}
        </span>
        {title}
      </h2>
      {children}
    </section>
  );
}

export function EInvoiceSettingsForm({
  businessId, canConfigure, initial, seller, vatRegistered, vatAnswered, sellerIssues, validatorInstalled, counts, bankAccounts, mockScenarios,
}: {
  businessId: string;
  canConfigure: boolean;
  initial: Values;
  seller: CanonicalParty;
  vatRegistered: boolean;
  vatAnswered: boolean;
  sellerIssues: ReadinessIssue[];
  validatorInstalled: boolean;
  counts: Record<string, number>;
  bankAccounts: { id: string; name: string; iban: string | null }[];
  mockScenarios: { value: string; label: string; description: string }[];
}) {
  const savedHere = useSavedHere();
  const [values, setValues] = useState(initial);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [pending, setPending] = useState(false);
  const isDirty = JSON.stringify(values) !== JSON.stringify(initial);
  const unfinished = useUnfinished({ name: "einvoicing", dirty: isDirty && canConfigure, values, restore: setValues });
  // The page was read again: what is typed and not saved stays on top of it.
  const opened = useRef(initial);
  useEffect(() => {
    if (opened.current === initial) return;
    unfinished.reread(opened.current, initial);
    opened.current = initial;
  }, [initial]); // eslint-disable-line react-hooks/exhaustive-deps -- only when the page was read again
  const set = <K extends keyof Values>(key: K, value: Values[K]) => setValues((current) => ({ ...current, [key]: value }));
  const scenario = mockScenarios.find((entry) => entry.value === values.mockScenario);
  const leavingTest = initial.aspEnvironment === "mock" && (values.aspEnvironment !== "mock" || !values.enabled);

  async function save() {
    setPending(true); setError(""); setFieldErrors({});
    const result = await saveAnswer(saveEInvoiceSettingsAction(businessId, { ...values, aspEnvironment: values.enabled ? values.aspEnvironment : "disabled" }));
    setPending(false);
    if (result.error) { setError(result.error); setFieldErrors(result.fieldErrors ?? {}); return; }
    opened.current = values;
    savedHere(result.message ?? CHANGES_SAVED);
  }

  const fieldError = (key: keyof Values) => fieldErrors[key]?.[0] ? <p className="text-xs text-danger">{fieldErrors[key][0]}</p> : null;
  const paymentReady = Boolean(values.defaultPaymentMeansCode) && (values.defaultPaymentMeansCode !== "30" || Boolean(bankAccounts.find((bank) => bank.id === values.defaultPaymentBankAccountId)?.iban));
  const detailsReady = sellerIssues.length === 0 && paymentReady;
  // Issues fixed on this page point at their own field; the others link to the page that owns the fact.
  const ownField: Partial<Record<string, string>> = { SELLER_TIN: "einv-tin", SELLER_REGISTRATION_TYPE: "einv-reg-type", SELLER_REGISTRATION_AUTHORITY: "einv-reg-authority", SELLER_PASSPORT_COUNTRY: "einv-reg-authority" };
  // One line per page to open, however many details it lacks.
  const missing = new Map<string, string[]>();
  for (const { ruleId, message, fix } of sellerIssues) {
    const href = fix.target !== "einvoice-settings" ? fixHref(businessId, fix, "") : ownField[ruleId] ? `#${ownField[ruleId]}` : "";
    missing.set(href, [...(missing.get(href) ?? []), message]);
  }

  return (
    <div className="max-w-4xl space-y-6">
      <UnfinishedBanner unfinished={unfinished} />
      {!canConfigure && <Callout tone="info">You can view these settings. Changing them needs the e-invoicing “Configure” permission.</Callout>}

      <Step number={1} title="Your details" done={detailsReady}>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div><dt className="text-xs text-muted-foreground">Legal name</dt><dd>{seller.legalName || "—"}</dd></div>
          {vatRegistered
            ? <div><dt className="text-xs text-muted-foreground">TRN</dt><dd className="tabular">{seller.trn || "—"}</dd></div>
            : <div><dt className="text-xs text-muted-foreground">VAT</dt><dd>{vatAnswered ? "Not registered" : "—"}</dd></div>}
          <div><dt className="text-xs text-muted-foreground">Address</dt><dd>{[seller.address.line1, seller.address.city, seller.address.countryCode].filter(Boolean).join(", ") || "—"}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Registration number</dt><dd>{seller.legalRegistration?.id ?? "—"}</dd></div>
        </dl>
        {sellerIssues.length > 0 && (
          <ul className="divide-y divide-border rounded-md border border-border text-sm">
            {[...missing].map(([href, messages]) => <Missing key={href} messages={messages} href={href || undefined} />)}
          </ul>
        )}
        <div className="grid gap-4 md:grid-cols-2">
          {!vatRegistered && vatAnswered && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5">
                <Label htmlFor="einv-tin">TIN</Label>
                <InfoTip label="About the TIN">Your 10-digit Tax Identification Number from the FTA (EmaraTax). A business registered for another tax has one already: the first 10 digits of that TRN. Otherwise generate one in EmaraTax.</InfoTip>
              </div>
              <Input id="einv-tin" inputMode="numeric" disabled={!canConfigure} maxLength={20} value={values.sellerTin} onChange={(event) => set("sellerTin", event.target.value)} />
              {fieldError("sellerTin")}
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="einv-reg-type">Registration type</Label>
            <Select id="einv-reg-type" ariaLabel="Registration type" disabled={!canConfigure} value={values.legalRegistrationType} onValueChange={(value) => set("legalRegistrationType", value)} options={REGISTRATION_TYPE_OPTIONS} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="einv-reg-authority">{values.legalRegistrationType === "PAS" ? "Passport country (2 letters, e.g. AE)" : "Issuing authority"}</Label>
            <Input id="einv-reg-authority" disabled={!canConfigure} maxLength={120} value={values.legalRegistrationAuthority} onChange={(event) => set("legalRegistrationAuthority", event.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="einv-payment">Payment method</Label>
            <Select id="einv-payment" ariaLabel="Payment method" disabled={!canConfigure} value={values.defaultPaymentMeansCode} onValueChange={(value) => set("defaultPaymentMeansCode", value)} options={PAYMENT_MEANS_OPTIONS} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="einv-bank">Pay into</Label>
            <Select searchable id="einv-bank" ariaLabel="Pay into" disabled={!canConfigure} value={values.defaultPaymentBankAccountId} onValueChange={(value) => set("defaultPaymentBankAccountId", value)} options={[{ value: "", label: "None" }, ...bankAccounts.map((bank) => ({ value: bank.id, label: `${bank.name}${bank.iban ? ` · ${bank.iban}` : " · no IBAN"}` }))]} />
            {!paymentReady && values.defaultPaymentMeansCode === "30" && <p className="text-xs text-warning">Credit transfer needs a bank account with an IBAN.</p>}
          </div>
        </div>
      </Step>

      <Step number={2} title="Connect" done={values.enabled && values.aspEnvironment === "mock"}>
        <CheckboxField
          disabled={!canConfigure}
          checked={values.enabled}
          onCheckedChange={(checked) => setValues((current) => ({ ...current, enabled: Boolean(checked), aspEnvironment: checked ? "mock" : current.aspEnvironment }))}
          label="Turn on e-invoicing in practice mode"
          description="E-invoices are made and checked. Nothing reaches your customers or the FTA until a provider is connected."
        />
        {fieldError("aspEnvironment")}
        {!validatorInstalled && <Callout tone="warning">The official checker is not installed on this server, so e-invoices can’t be checked or sent.</Callout>}
        {leavingTest && <Callout tone="warning">Practice e-invoices go back to “{EINVOICE_STATUS_LABEL.Ready}”.</Callout>}
      </Step>

      <Step number={3} title="Start" done={values.enabled && Boolean(values.startDate)}>
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              <Label htmlFor="einv-start">Start date</Label>
              <InfoTip label="About the start date">Invoices dated before it need no e-invoice. Earlier posted ones from this date on are listed for you to send; they are never sent by themselves.</InfoTip>
            </div>
            <Input id="einv-start" type="date" disabled={!canConfigure} value={values.startDate} onChange={(event) => set("startDate", event.target.value)} />
            {fieldError("startDate")}
          </div>
          <div className="space-y-1.5">
            <Label>Sending</Label>
            <div className={canConfigure ? undefined : "pointer-events-none opacity-60"}>
              <SegmentedControl ariaLabel="Sending" size="md" value={values.submissionMode} onValueChange={(value) => canConfigure && set("submissionMode", value)} options={SENDING_OPTIONS} />
            </div>
          </div>
        </div>
      </Step>

      <details className="group rounded-lg border border-border bg-surface-raised p-4" open={(vatRegistered && Boolean(fieldErrors.endpointIdentifier)) || undefined}>
        <summary className="cursor-pointer text-sm font-semibold select-none">Advanced</summary>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {vatRegistered && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5">
                <Label htmlFor="einv-endpoint">Electronic address</Label>
                <InfoTip label="About the electronic address">Leave it empty: your e-invoicing address is the first 10 digits of your TRN{seller.endpoint ? ` (${seller.endpoint.id})` : ""}. Only VAT groups need a different one.</InfoTip>
              </div>
              <Input id="einv-endpoint" disabled={!canConfigure} maxLength={20} value={values.endpointIdentifier} onChange={(event) => set("endpointIdentifier", event.target.value)} />
              {fieldError("endpointIdentifier")}
            </div>
          )}
          {values.enabled && values.aspEnvironment === "mock" && (
            <div className="space-y-1.5">
              <Label htmlFor="einv-scenario">Practice result</Label>
              <Select id="einv-scenario" ariaLabel="Practice result" disabled={!canConfigure} value={values.mockScenario} onValueChange={(value) => set("mockScenario", value)} options={mockScenarios.map((entry) => ({ value: entry.value, label: entry.label }))} />
              {scenario && <p className="text-xs text-muted-foreground">{scenario.description}</p>}
            </div>
          )}
        </div>
        <p className="mt-4 text-xs text-muted-foreground">Format: PINT AE {CURRENT_PINT_AE_VERSION}</p>
      </details>

      {Object.keys(counts).length > 0 && (
        <p className="text-sm text-muted-foreground">
          {Object.entries(counts).map(([status, count]) => `${count} ${EINVOICE_STATUS_LABEL[status as EInvoiceDisplayStatus].toLowerCase()}`).join(" · ")} — <Link className="text-primary hover:underline" href={`/b/${businessId}/einvoicing`}>open the e-invoice register</Link>
        </p>
      )}

      {error && <FormError message={error} />}
      {canConfigure && (
        <SaveBar dirty={isDirty} saving={pending} onSave={save} onDiscard={() => { setValues(initial); setError(""); setFieldErrors({}); }} />
      )}
    </div>
  );
}

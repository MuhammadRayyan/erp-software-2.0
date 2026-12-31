"use client";

import { wrongDateInTheWay } from "@/lib/wrong-date";
import { DetourLink } from "@/components/detour-link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { cn } from "@/lib/cn";
import { FIELD_OF_RULE, fixHref } from "@/modules/einvoicing/ui/fix-href";
import { FormError } from "@/components/form-error";
import { SaveBar } from "@/components/ui/save-bar";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { useUnfinished } from "@/hooks/use-unfinished";
import { useSavedHere } from "@/hooks/use-way-back";
import { CHANGES_SAVED } from "@/lib/saved-notice";
import { paymentMethodOptions } from "@/modules/documents/payment-methods";
import { LEGAL_REGISTRATION_TYPES } from "@/modules/einvoicing/domain/codelists/registration-types";
import type { CanonicalParty } from "@/modules/einvoicing/domain/canonical";
import { whatIsMissing } from "@/modules/einvoicing/readiness/missing";
import { paymentAccountIssue, paymentMeansIssue, type ReadinessIssue } from "@/modules/einvoicing/readiness/rules";
import { IssuingAuthorityPicker } from "@/modules/shared/issuing-authority-picker";
import { useAskedField } from "@/hooks/use-asked-field";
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
const REGISTRATION_TYPE_OPTIONS = SELLER_TYPES.map((type) => ({ value: type.code, label: type.name }));

/** What is missing on another page, with the way there. */
function Missing({ sentences, href }: { sentences: string[]; href?: string }) {
  return (
    <li className="flex items-center justify-between gap-3 px-3 py-2">
      <span className="text-warning">{sentences.map((sentence) => <span key={sentence} className="block">{sentence}</span>)}</span>
      {href && <Button asChild size="sm" variant="secondary"><DetourLink back="resume" href={href}>Fix</DetourLink></Button>}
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
  businessId, canConfigure, initial, seller, vatRegistered, vatAnswered, sellerIssues, validatorInstalled, mainBankHasIban, bankAccounts, mockScenarios,
}: {
  businessId: string;
  canConfigure: boolean;
  initial: Values;
  seller: CanonicalParty;
  vatRegistered: boolean;
  vatAnswered: boolean;
  sellerIssues: ReadinessIssue[];
  validatorInstalled: boolean;
  /** A bank transfer without a chosen account is paid into the main bank account. */
  mainBankHasIban: boolean;
  bankAccounts: { id: string; name: string; iban: string | null }[];
  mockScenarios: { value: string; label: string }[];
}) {
  const savedHere = useSavedHere();
  useAskedField();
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
  const leavingTest = initial.aspEnvironment === "mock" && (values.aspEnvironment !== "mock" || !values.enabled);

  async function save() {
    if (wrongDateInTheWay()) return;
    setPending(true); setError(""); setFieldErrors({});
    const result = await saveAnswer(saveEInvoiceSettingsAction(businessId, { ...values, aspEnvironment: values.enabled ? values.aspEnvironment : "disabled" }));
    setPending(false);
    if (result.error) { setError(result.error); setFieldErrors(result.fieldErrors ?? {}); return; }
    opened.current = values;
    savedHere(result.message ?? CHANGES_SAVED);
  }

  const fieldError = (key: keyof Values) => fieldErrors[key]?.[0] ? <p className="text-xs text-danger">{fieldErrors[key][0]}</p> : null;
  // Everything at once: what other pages have in the list below, what this page has under its own field.
  const chosenBank = bankAccounts.find((bank) => bank.id === values.defaultPaymentBankAccountId);
  const ibanMissing = values.defaultPaymentMeansCode === "30" && !chosenBank?.iban && !mainBankHasIban;
  const own = new Map(sellerIssues.filter((issue) => issue.fix.target === "einvoice-settings").map((issue) => [FIELD_OF_RULE[issue.ruleId], issue]));
  const elsewhere = whatIsMissing([...sellerIssues.filter((issue) => issue.fix.target !== "einvoice-settings"), ...(ibanMissing ? [paymentAccountIssue()] : [])]);
  const noPayment = values.defaultPaymentMeansCode ? null : paymentMeansIssue();
  const detailsReady = sellerIssues.length === 0 && !noPayment && !ibanMissing;
  /** Under a field of this page: what was missing or wrong when the page was read, until it is changed. */
  const note = (id: string, key: keyof Values) => {
    const issue = own.get(id);
    return issue && values[key] === initial[key] ? <p className="text-xs text-warning">{issue.missing ? "Missing" : issue.message}</p> : null;
  };

  return (
    <div className="max-w-4xl space-y-6">
      <UnfinishedBanner unfinished={unfinished} />
      {!canConfigure && <Callout tone="info">An administrator sets this up.</Callout>}

      <Step number={1} title="Your details" done={detailsReady}>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div><dt className="text-xs text-muted-foreground">Legal name</dt><dd>{seller.legalName || "—"}</dd></div>
          {vatRegistered
            ? <div><dt className="text-xs text-muted-foreground">TRN</dt><dd className="tabular">{seller.trn || "—"}</dd></div>
            : <div><dt className="text-xs text-muted-foreground">VAT</dt><dd>{vatAnswered ? "Not registered" : "—"}</dd></div>}
          <div><dt className="text-xs text-muted-foreground">Address</dt><dd>{[seller.address.line1, seller.address.city, seller.address.countryCode].filter(Boolean).join(", ") || "—"}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Registration number</dt><dd>{seller.legalRegistration?.id || "—"}</dd></div>
        </dl>
        {elsewhere.length > 0 && (
          <ul className="divide-y divide-border rounded-md border border-border text-sm">
            {elsewhere.map(({ key, fix, ruleId, sentences }) => <Missing key={key} sentences={sentences} href={canConfigure ? fixHref(businessId, fix, "", ruleId) : undefined} />)}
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
              {fieldError("sellerTin") ?? note("einv-tin", "sellerTin")}
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="einv-reg-type">Registration type</Label>
            <Select id="einv-reg-type" ariaLabel="Registration type" disabled={!canConfigure} value={values.legalRegistrationType} onValueChange={(value) => set("legalRegistrationType", value)} options={REGISTRATION_TYPE_OPTIONS} />
            {note("einv-reg-type", "legalRegistrationType")}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="einv-reg-authority">{values.legalRegistrationType === "PAS" ? "Passport country (2 letters, e.g. AE)" : "Issuing authority"}</Label>
            {values.legalRegistrationType === "PAS"
              ? <Input id="einv-reg-authority" disabled={!canConfigure} maxLength={120} value={values.legalRegistrationAuthority} onChange={(event) => set("legalRegistrationAuthority", event.target.value)} />
              : <IssuingAuthorityPicker id="einv-reg-authority" disabled={!canConfigure} value={values.legalRegistrationAuthority} onChange={(value) => set("legalRegistrationAuthority", value)} emirate={seller.address.subdivision} />}
            {note("einv-reg-authority", "legalRegistrationAuthority")}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="einv-payment">Payment method</Label>
            <Select id="einv-payment" ariaLabel="Payment method" disabled={!canConfigure} value={values.defaultPaymentMeansCode} onValueChange={(value) => set("defaultPaymentMeansCode", value)} options={[{ value: "", label: "None" }, ...paymentMethodOptions(initial.defaultPaymentMeansCode)]} />
            {noPayment && <p className="text-xs text-warning">Missing</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="einv-bank">Pay into</Label>
            <Select searchable id="einv-bank" ariaLabel="Pay into" disabled={!canConfigure} value={values.defaultPaymentBankAccountId} onValueChange={(value) => set("defaultPaymentBankAccountId", value)} options={[{ value: "", label: "None" }, ...bankAccounts.map((bank) => ({ value: bank.id, label: `${bank.name}${bank.iban ? ` · ${bank.iban}` : " · no IBAN"}` }))]} />
          </div>
        </div>
      </Step>

      <Step number={2} title="Connect" done={values.enabled && values.aspEnvironment === "mock"}>
        <CheckboxField
          disabled={!canConfigure}
          checked={values.enabled}
          onCheckedChange={(checked) => setValues((current) => ({ ...current, enabled: Boolean(checked), aspEnvironment: checked ? "mock" : current.aspEnvironment }))}
          label="Turn on e-invoicing in practice mode"
          description="Nothing reaches your customers or the FTA."
        />
        {fieldError("aspEnvironment")}
        {!validatorInstalled && <Callout tone="warning">The official checker is not installed on this server, so e-invoices can’t be checked or sent.</Callout>}
        {leavingTest && <Callout tone="info">Practice e-invoices are no longer shown.</Callout>}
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
            </div>
          )}
        </div>
      </details>

      {error && <FormError message={error} />}
      {canConfigure && (
        <SaveBar dirty={isDirty} saving={pending} onSave={save} onDiscard={() => { setValues(initial); setError(""); setFieldErrors({}); }} />
      )}
    </div>
  );
}

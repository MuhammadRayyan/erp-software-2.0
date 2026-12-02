"use client";

import Link from "@/components/ui/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectNative } from "@/components/ui/select-native";
import { Badge } from "@/components/ui/badge";
import { FormError } from "@/components/form-error";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { PAYMENT_MEANS_CODES } from "@/modules/einvoicing/domain/codelists";
import { LEGAL_REGISTRATION_TYPES } from "@/modules/einvoicing/domain/codelists/registration-types";
import type { CanonicalParty } from "@/modules/einvoicing/domain/canonical";
import type { ReadinessIssue } from "@/modules/einvoicing/readiness/rules";
import { saveEInvoiceSettingsAction } from "@/modules/einvoicing/actions";
import { Callout } from "@/components/ui/callout";
import { InfoTip } from "@/components/ui/info-tip";

type Values = {
  enabled: boolean;
  aspEnvironment: "disabled" | "mock";
  submissionMode: "manual" | "auto_on_post";
  mockScenario: string;
  legalRegistrationType: string;
  legalRegistrationAuthority: string;
  defaultPaymentMeansCode: string;
  defaultPaymentBankAccountId: string;
  endpointIdentifier: string;
};

const SELLER_TYPES = LEGAL_REGISTRATION_TYPES.filter((type) => (type.parties as readonly string[]).includes("seller"));

export function EInvoiceSettingsForm({
  businessId, canConfigure, initial, seller, vatRegistered, sellerIssues, validatorInstalled, counts, bankAccounts, mockScenarios,
}: {
  businessId: string;
  canConfigure: boolean;
  initial: Values;
  seller: CanonicalParty;
  vatRegistered: boolean;
  sellerIssues: ReadinessIssue[];
  validatorInstalled: boolean;
  counts: Record<string, number>;
  bankAccounts: { id: string; name: string; iban: string | null }[];
  mockScenarios: { value: string; label: string; description: string }[];
}) {
  const router = useRouter();
  const [values, setValues] = useState(initial);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [pending, setPending] = useState(false);
  useEffect(() => setValues(initial), [initial]);
  const isDirty = JSON.stringify(values) !== JSON.stringify(initial);
  useUnsavedChanges(isDirty && canConfigure);
  const set = <K extends keyof Values>(key: K, value: Values[K]) => setValues((current) => ({ ...current, [key]: value }));
  const scenario = mockScenarios.find((entry) => entry.value === values.mockScenario);
  const leavingTest = initial.aspEnvironment === "mock" && (values.aspEnvironment !== "mock" || !values.enabled);

  async function save() {
    setPending(true); setError(""); setFieldErrors({});
    const result = await saveEInvoiceSettingsAction(businessId, { ...values, aspEnvironment: values.enabled ? values.aspEnvironment : "disabled" });
    setPending(false);
    if (result.error) { setError(result.error); setFieldErrors(result.fieldErrors ?? {}); return; }
    toast.success(result.message ?? "E-invoicing settings saved.");
    router.refresh();
  }

  const fieldError = (key: keyof Values) => fieldErrors[key]?.[0] ? <p className="text-xs text-danger">{fieldErrors[key][0]}</p> : null;
  const sellerReady = sellerIssues.length === 0;

  return (
    <div className="max-w-4xl space-y-6">
      {!canConfigure && <Callout tone="info">You can view these settings. Changing them needs the E-Invoicing “Configure” permission.</Callout>}

      <section className="rounded-lg border border-border bg-surface-raised p-4 space-y-4">
        <h2 className="text-sm font-semibold">Provider</h2>
        <label className="flex cursor-pointer select-none items-center gap-3">
          <Checkbox disabled={!canConfigure} checked={values.enabled} onCheckedChange={(checked) => setValues((current) => ({ ...current, enabled: Boolean(checked), aspEnvironment: checked ? (current.aspEnvironment === "disabled" ? "mock" : current.aspEnvironment) : current.aspEnvironment }))} aria-label="Enable e-invoicing" />
          <span>
            <span className="block font-medium">Enable e-invoicing</span>
            <span className="block text-sm text-muted-foreground">Posted sales invoices and credit notes get an e-invoice snapshot and can be submitted.</span>
          </span>
        </label>
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="einv-environment">Environment</Label>
            <SelectNative id="einv-environment" disabled={!canConfigure || !values.enabled} value={values.aspEnvironment} onChange={(event) => set("aspEnvironment", event.target.value as Values["aspEnvironment"])}>
              <option value="mock">Mock provider (testing, nothing leaves the server)</option>
              <option value="sandbox" disabled>Provider sandbox — available with a real provider (Phase 2)</option>
              <option value="production" disabled>Production — available with a real provider (Phase 2)</option>
            </SelectNative>
            {fieldError("aspEnvironment")}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="einv-mode">Submission</Label>
            <SelectNative id="einv-mode" disabled={!canConfigure} value={values.submissionMode} onChange={(event) => set("submissionMode", event.target.value as Values["submissionMode"])}>
              <option value="manual">Manual — submit from the document or the register</option>
              <option value="auto_on_post">Automatic — queue as soon as a posted document is ready</option>
            </SelectNative>
          </div>
          {values.enabled && values.aspEnvironment === "mock" && (
            <div className="space-y-1.5 md:col-span-2">
              <Label htmlFor="einv-scenario">Mock outcome</Label>
              <SelectNative id="einv-scenario" disabled={!canConfigure} value={values.mockScenario} onChange={(event) => set("mockScenario", event.target.value)}>
                {mockScenarios.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
              </SelectNative>
              {scenario && <p className="text-xs text-muted-foreground">{scenario.description} Applies to documents submitted from now on.</p>}
            </div>
          )}
        </div>
        {leavingTest && <Callout tone="warning">Leaving the mock environment resets its test e-invoices to Ready (the attempt log is kept).</Callout>}
        <p className="text-xs text-muted-foreground">
          Official validator: {validatorInstalled ? <Badge tone="success">installed (PINT AE 1.0.4)</Badge> : <Badge tone="warning">not installed — documents are not validated before sending to the mock</Badge>}
        </p>
      </section>

      <section className="rounded-lg border border-border bg-surface-raised p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Your business on e-invoices</h2>
          <Badge tone={sellerReady && vatRegistered ? "success" : "warning"}>{sellerReady && vatRegistered ? "Ready" : "Needs attention"}</Badge>
        </div>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div><dt className="text-xs text-muted-foreground">Legal name</dt><dd>{seller.legalName || "—"}</dd></div>
          <div><dt className="text-xs text-muted-foreground">TRN · electronic address</dt><dd className="tabular">{seller.trn || "—"}{seller.endpoint ? ` · ${seller.endpoint.scheme}:${seller.endpoint.id}` : ""}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Address</dt><dd>{[seller.address.line1, seller.address.city, seller.address.subdivision, seller.address.countryCode].filter(Boolean).join(", ") || "—"}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Registration number</dt><dd>{seller.legalRegistration?.id ?? "—"}</dd></div>
        </dl>
        <p className="text-xs text-muted-foreground">
          Edit these in <Link className="text-primary hover:underline" href={`/b/${businessId}/settings/business-profile`}>Business profile</Link> and <Link className="text-primary hover:underline" href={`/b/${businessId}/settings/tax`}>VAT settings</Link>.
        </p>
        {!vatRegistered && <p className="text-sm text-warning">The business is not marked as VAT registered: its documents are not e-invoiced yet (out-of-scope e-invoices for non-registered businesses come later).</p>}
        {sellerIssues.length > 0 && (
          <ul className="space-y-1 text-sm">
            {sellerIssues.map((issue) => <li key={issue.ruleId} className="flex gap-2"><span className="text-warning" aria-hidden>●</span>{issue.message}</li>)}
          </ul>
        )}
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="einv-reg-type">Registration type</Label>
            <SelectNative id="einv-reg-type" disabled={!canConfigure} value={values.legalRegistrationType} onChange={(event) => set("legalRegistrationType", event.target.value)}>
              <option value="">Choose…</option>
              {SELLER_TYPES.map((type) => <option key={type.code} value={type.code}>{type.name}</option>)}
            </SelectNative>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="einv-reg-authority">{values.legalRegistrationType === "PAS" ? "Passport issuing country (ISO code)" : "Issuing authority"}</Label>
            <Input id="einv-reg-authority" disabled={!canConfigure} maxLength={120} placeholder={values.legalRegistrationType === "PAS" ? "AE" : "Dubai Department of Economy and Tourism"} value={values.legalRegistrationAuthority} onChange={(event) => set("legalRegistrationAuthority", event.target.value)} />
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              <Label htmlFor="einv-endpoint">Electronic address override <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <InfoTip label="About the electronic address">Leave it empty: your e-invoicing address is the first 10 digits of your TRN. Only VAT groups need a different one.</InfoTip>
            </div>
            <Input id="einv-endpoint" disabled={!canConfigure} maxLength={20} placeholder="Derived from the TRN" value={values.endpointIdentifier} onChange={(event) => set("endpointIdentifier", event.target.value)} />
            {fieldError("endpointIdentifier")}
          </div>
        </div>
      </section>

      <section className="rounded-lg border border-border bg-surface-raised p-4 space-y-4">
        <h2 className="text-sm font-semibold">Defaults for new invoices</h2>
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              <Label htmlFor="einv-payment">Payment method</Label>
              <InfoTip label="About payment method">Used when an invoice doesn&apos;t name its own payment method.</InfoTip>
            </div>
            <SelectNative id="einv-payment" disabled={!canConfigure} value={values.defaultPaymentMeansCode} onChange={(event) => set("defaultPaymentMeansCode", event.target.value)}>
              <option value="">None</option>
              {PAYMENT_MEANS_CODES.map((means) => <option key={means.code} value={means.code}>{means.name}</option>)}
            </SelectNative>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="einv-bank">Pay into</Label>
            <SelectNative id="einv-bank" disabled={!canConfigure} value={values.defaultPaymentBankAccountId} onChange={(event) => set("defaultPaymentBankAccountId", event.target.value)}>
              <option value="">None</option>
              {bankAccounts.map((bank) => <option key={bank.id} value={bank.id}>{bank.name}{bank.iban ? ` · ${bank.iban}` : " · no IBAN"}</option>)}
            </SelectNative>
            {values.defaultPaymentMeansCode === "30" && !bankAccounts.find((bank) => bank.id === values.defaultPaymentBankAccountId)?.iban && <p className="text-xs text-warning">Credit transfer needs a bank account with an IBAN.</p>}
          </div>
        </div>
      </section>

      {Object.keys(counts).length > 0 && (
        <p className="text-sm text-muted-foreground">
          {Object.entries(counts).map(([status, count]) => `${count} ${status}`).join(" · ")} — <Link className="text-primary hover:underline" href={`/b/${businessId}/einvoicing`}>open the e-invoice register</Link>
        </p>
      )}

      {error && <FormError message={error} />}
      {canConfigure && (
        <div className="flex justify-end">
          <Button permission="configure" permissionModule="einvoicing" onClick={save} disabled={pending || !isDirty}>{pending ? "Saving…" : "Save e-invoicing settings"}</Button>
        </div>
      )}
    </div>
  );
}

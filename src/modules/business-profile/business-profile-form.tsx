"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Building2, Mail, MapPin, Image as ImageIcon } from "lucide-react";
import { SaveBar } from "@/components/ui/save-bar";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/ui/form-field";
import { RevealField } from "@/components/ui/reveal-field";
import { Callout } from "@/components/ui/callout";
import { FormError } from "@/components/form-error";
import { SettingsTabs } from "@/components/settings-tabs";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { useUnfinished } from "@/hooks/use-unfinished";
import { useAskedField } from "@/hooks/use-asked-field";
import { trnWarning } from "@/modules/tax/trn-validation";
import { useSavedHere } from "@/hooks/use-way-back";
import { updateBusinessProfileAction } from "./actions";
import { LogoField } from "./logo-field";
import type { BusinessProfileInput } from "./business-profile-input";
import type { ResolvedBusinessProfile } from "./business-profile-service";
import { Select } from "@/components/ui/select";
import { COUNTRY_OPTIONS, EMIRATE_OPTIONS, countries, parseEmirate } from "@/modules/einvoicing/domain/codelists";
import { saveAnswer } from "@/lib/action-result";
import { CHANGES_SAVED } from "@/lib/saved-notice";

const EMIRATE_SELECT_OPTIONS = [{ value: "", label: "Choose emirate" }, ...EMIRATE_OPTIONS.map((e) => ({ value: e.value, label: e.label }))];

type ProfileKey = keyof BusinessProfileInput;

function differs(values: BusinessProfileInput, saved: BusinessProfileInput) {
  return (Object.keys(saved) as ProfileKey[]).some((key) => values[key] !== saved[key]);
}

function snapshot(initial: ResolvedBusinessProfile): BusinessProfileInput {
  return {
    legalName: initial.legalName ?? "",
    tradingName: initial.tradingName ?? "",
    companyRegistrationNumber: initial.companyRegistrationNumber ?? "",
    taxId: initial.taxId ?? "",
    email: initial.email ?? "",
    phone: initial.phone ?? "",
    website: initial.website ?? "",
    addressLine1: initial.addressLine1 ?? "",
    addressLine2: initial.addressLine2 ?? "",
    city: initial.city ?? "",
    stateOrEmirate: (initial.countryCode ?? "AE") === "AE" ? (parseEmirate(initial.stateOrEmirate) ?? initial.stateOrEmirate ?? "") : (initial.stateOrEmirate ?? ""),
    postalCode: initial.postalCode ?? "",
    country: initial.country ?? "United Arab Emirates",
    countryCode: initial.countryCode ?? "AE",
    logoUrl: initial.logoUrl ?? "",
    molEstablishmentId: initial.molEstablishmentId ?? "",
    wpsBankRoutingCode: initial.wpsBankRoutingCode ?? "",
  };
}

/**
 * Business profile page tabs: Details, Contact & address, Branding, then the
 * regional formats tab passed in. The profile tabs are one form: Save on any
 * of them saves everything changed on all three.
 */
export function BusinessProfileTabs({
  businessId,
  initial,
  isAdmin,
  regional,
}: {
  businessId: string;
  initial: ResolvedBusinessProfile;
  isAdmin: boolean;
  regional: ReactNode;
}) {
  const savedHere = useSavedHere();
  useAskedField();
  const [opened, setOpened] = useState(initial);
  const [values, setValues] = useState<BusinessProfileInput>(() => snapshot(initial));
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState("");
  const saved = snapshot(opened);
  const set = (patch: Partial<BusinessProfileInput>) => setValues((current) => ({ ...current, ...patch }));
  const dirty = isAdmin && differs(values, saved);
  const unfinished = useUnfinished({ dirty, values, restore: setValues });
  // The page was read again (after a save here or elsewhere): what is typed stays on top of it.
  useEffect(() => {
    if (initial.updatedAt === opened.updatedAt) return;
    setOpened(initial);
    unfinished.reread(saved, snapshot(initial));
  }, [initial]); // eslint-disable-line react-hooks/exhaustive-deps -- only when the page was read again

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!isAdmin || saving) return;
    setSaving(true);
    setServerError("");
    const result = await saveAnswer(updateBusinessProfileAction(businessId, { ...values, version: opened.updatedAt }));
    setSaving(false);
    // Name the field when the server says which one is wrong.
    if (result.error) return setServerError(result.fieldErrors ? (Object.values(result.fieldErrors).flat().find(Boolean) ?? result.error) : result.error);
    if (result.profile) {
      setOpened(result.profile);
      setValues(snapshot(result.profile));
    }
    savedHere(result.vatEmirate ? `${CHANGES_SAVED}. VAT emirate changed to ${result.vatEmirate} too` : CHANGES_SAVED);
  }

  const section = (fields: ReactNode) => (
    <form onSubmit={save} className="space-y-8 max-w-4xl">
      {!isAdmin && <Callout tone="info">Only administrators can change the business profile.</Callout>}
      <UnfinishedBanner unfinished={unfinished} />
      {fields}
      {serverError && <FormError message={serverError} />}
      {isAdmin && (
        <SaveBar
          dirty={dirty}
          saving={saving}
          onDiscard={() => {
            setValues(saved);
            setServerError("");
          }}
        />
      )}
    </form>
  );

  return (
    <SettingsTabs
      ariaLabel="Business profile sections"
      tabs={[
        { value: "details", label: "Details", content: section(<DetailsFields values={values} set={set} disabled={!isAdmin} />) },
        { value: "contact", label: "Contact & address", content: section(<ContactFields values={values} set={set} disabled={!isAdmin} />) },
        { value: "branding", label: "Branding", content: section(<BrandingFields values={values} set={set} disabled={!isAdmin} />) },
        { value: "regional", label: "Regional formats", content: regional },
      ]}
    />
  );
}

type FieldsProps = {
  values: BusinessProfileInput;
  set: (patch: Partial<BusinessProfileInput>) => void;
  disabled: boolean;
};

function SectionCard({ icon: Icon, title, children }: { icon: typeof Building2; title: string; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-border bg-surface-raised p-6 shadow-xs space-y-4">
      <div className="flex items-center gap-2 border-b border-border pb-3">
        <Icon className="size-4 text-primary" />
        <h2 className="text-base font-semibold text-foreground">{title}</h2>
      </div>
      {children}
    </section>
  );
}

function DetailsFields({ values, set, disabled }: FieldsProps) {
  // Payroll (WPS) details only matter for salary files, so they sit behind a tick box.
  const [wpsTicked, setWpsTicked] = useState(false);
  const wpsOn = wpsTicked || Boolean(values.molEstablishmentId || values.wpsBankRoutingCode);
  return (
    <SectionCard icon={Building2} title="Names and registration">
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="Trading name" htmlFor="tradingName">
          <Input
            id="tradingName"
            value={values.tradingName}
            onChange={(e) => set({ tradingName: e.target.value })}
            disabled={disabled}
          />
        </FormField>

        <FormField label="Legal name" htmlFor="legalName" info="Prints on tax invoices and credit notes. Other documents carry the trading name.">
          <Input
            id="legalName"
            value={values.legalName}
            onChange={(e) => set({ legalName: e.target.value })}
            disabled={disabled}
          />
        </FormField>

        <FormField label="TRN" htmlFor="taxId" info="Your VAT registration number (15 digits in the UAE). It prints on tax invoices.">
          <Input
            id="taxId"
            value={values.taxId}
            onChange={(e) => set({ taxId: e.target.value })}
            disabled={disabled}
          />
          {trnWarning(values.taxId) && <p className="mt-1.5 text-xs text-warning">{trnWarning(values.taxId)}</p>}
        </FormField>

        <FormField label="Trade licence number" htmlFor="companyRegistrationNumber">
          <Input
            id="companyRegistrationNumber"
            value={values.companyRegistrationNumber}
            onChange={(e) => set({ companyRegistrationNumber: e.target.value })}
            disabled={disabled}
          />
        </FormField>

        <RevealField
          className="sm:col-span-2"
          label="Payroll (WPS) details"
          checked={wpsOn}
          disabled={disabled}
          onCheckedChange={(next) => {
            setWpsTicked(next);
            if (!next) set({ molEstablishmentId: "", wpsBankRoutingCode: "" });
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="MOL / MOHRE establishment ID (13 digits)" htmlFor="molEstablishmentId">
              <Input
                id="molEstablishmentId"
                value={values.molEstablishmentId}
                onChange={(e) => set({ molEstablishmentId: e.target.value })}
                disabled={disabled}
              />
            </FormField>

            <FormField label="WPS bank routing code (9 digits)" htmlFor="wpsBankRoutingCode">
              <Input
                id="wpsBankRoutingCode"
                value={values.wpsBankRoutingCode}
                onChange={(e) => set({ wpsBankRoutingCode: e.target.value })}
                disabled={disabled}
              />
            </FormField>
          </div>
        </RevealField>
      </div>
    </SectionCard>
  );
}

function ContactFields({ values, set, disabled }: FieldsProps) {
  const isUae = values.countryCode === "AE";
  return (
    <>
      <SectionCard icon={Mail} title="Contact">
        <div className="grid gap-4 sm:grid-cols-3">
          <FormField label="Email" htmlFor="email">
            <Input
              id="email"
              type="email"
              value={values.email}
              onChange={(e) => set({ email: e.target.value })}
              disabled={disabled}
            />
          </FormField>

          <FormField label="Phone" htmlFor="phone">
            <Input
              id="phone"
              type="tel"
              value={values.phone}
              onChange={(e) => set({ phone: e.target.value })}
              disabled={disabled}
            />
          </FormField>

          <FormField label="Website" htmlFor="website">
            <Input
              id="website"
              value={values.website}
              onChange={(e) => set({ website: e.target.value })}
              disabled={disabled}
            />
          </FormField>
        </div>
      </SectionCard>

      <SectionCard icon={MapPin} title="Registered address">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label="Address line 1" htmlFor="addressLine1" className="sm:col-span-2">
            <Input
              id="addressLine1"
              value={values.addressLine1}
              onChange={(e) => set({ addressLine1: e.target.value })}
              disabled={disabled}
            />
          </FormField>

          <FormField label="Address line 2" htmlFor="addressLine2" className="sm:col-span-2">
            <Input
              id="addressLine2"
              value={values.addressLine2}
              onChange={(e) => set({ addressLine2: e.target.value })}
              disabled={disabled}
            />
          </FormField>

          <FormField label="City" htmlFor="city">
            <Input
              id="city"
              value={values.city}
              onChange={(e) => set({ city: e.target.value })}
              disabled={disabled}
            />
          </FormField>

          <FormField label={isUae ? "Emirate" : "State / province"} htmlFor="stateOrEmirate">
            {isUae ? (
              <Select
                id="stateOrEmirate"
                ariaLabel="Emirate"
                value={parseEmirate(values.stateOrEmirate) ?? ""}
                onValueChange={(value) => set({ stateOrEmirate: value })}
                disabled={disabled}
                options={EMIRATE_SELECT_OPTIONS}
              />
            ) : (
              <Input
                id="stateOrEmirate"
                value={values.stateOrEmirate}
                onChange={(e) => set({ stateOrEmirate: e.target.value })}
                disabled={disabled}
              />
            )}
          </FormField>

          <FormField label="Postal code / P.O. Box" htmlFor="postalCode">
            <Input
              id="postalCode"
              value={values.postalCode}
              onChange={(e) => set({ postalCode: e.target.value })}
              disabled={disabled}
            />
          </FormField>

          <FormField label="Country" htmlFor="country">
            <Select searchable
              id="country"
              ariaLabel="Country"
              value={values.countryCode}
              onValueChange={(value) => set({
                countryCode: value,
                country: countries.name(value) ?? value,
                stateOrEmirate: value === "AE" ? (parseEmirate(values.stateOrEmirate) ?? "") : values.stateOrEmirate,
              })}
              disabled={disabled}
              options={COUNTRY_OPTIONS}
            />
          </FormField>
        </div>
      </SectionCard>
    </>
  );
}

function BrandingFields({ values, set, disabled }: FieldsProps) {
  return (
    <SectionCard icon={ImageIcon} title="Branding & logo">
      <LogoField value={values.logoUrl ?? ""} onChange={(logoUrl) => set({ logoUrl })} disabled={disabled} />
    </SectionCard>
  );
}

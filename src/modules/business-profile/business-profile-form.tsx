"use client";

import { useState, type ReactNode } from "react";
import { Building2, Mail, MapPin, Image as ImageIcon } from "lucide-react";
import { toast } from "@/lib/toast";
import { SaveBar } from "@/components/ui/save-bar";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/ui/form-field";
import { RevealField } from "@/components/ui/reveal-field";
import { Callout } from "@/components/ui/callout";
import { FormError } from "@/components/form-error";
import { SettingsTabs } from "@/components/settings-tabs";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { updateBusinessProfileAction } from "./actions";
import { LogoField } from "./logo-field";
import type { BusinessProfileInput } from "./business-profile-input";
import type { ResolvedBusinessProfile } from "./business-profile-service";
import { Select } from "@/components/ui/select";
import { COUNTRY_OPTIONS, EMIRATE_OPTIONS, countries, parseEmirate } from "@/modules/einvoicing/domain/codelists";

const EMIRATE_SELECT_OPTIONS = [{ value: "", label: "Choose emirate" }, ...EMIRATE_OPTIONS.map((e) => ({ value: e.value, label: e.label }))];

type ProfileKey = keyof BusinessProfileInput;

/** The fields each tab owns. A tab saves only its own fields. */
const DETAILS_KEYS: ProfileKey[] = [
  "tradingName",
  "legalName",
  "taxId",
  "companyRegistrationNumber",
  "molEstablishmentId",
  "wpsBankRoutingCode",
];
const CONTACT_KEYS: ProfileKey[] = [
  "email",
  "phone",
  "website",
  "addressLine1",
  "addressLine2",
  "city",
  "stateOrEmirate",
  "postalCode",
  "country",
  "countryCode",
];
const BRANDING_KEYS: ProfileKey[] = ["logoUrl"];

function pick(values: BusinessProfileInput, keys: ProfileKey[]): Partial<BusinessProfileInput> {
  return Object.fromEntries(keys.map((key) => [key, values[key]]));
}

function changed(values: BusinessProfileInput, saved: BusinessProfileInput, keys: ProfileKey[]) {
  return keys.some((key) => values[key] !== saved[key]);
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
 * regional formats tab passed in. The profile tabs share one draft and one
 * last-saved copy; each tab saves only its own fields, merged into the
 * last-saved values, so saving one tab never sends another tab's unsaved edits
 * or wipes its saved ones.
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
  const [saved, setSaved] = useState<BusinessProfileInput>(() => snapshot(initial));
  const [values, setValues] = useState<BusinessProfileInput>(() => snapshot(initial));
  const set = (patch: Partial<BusinessProfileInput>) => setValues((current) => ({ ...current, ...patch }));
  // One save at a time across the tabs: each save sends the whole profile, so a
  // second save started before the first returns would resend stale values.
  const [saving, setSaving] = useState(false);

  useUnsavedChanges(isAdmin && changed(values, saved, [...DETAILS_KEYS, ...CONTACT_KEYS, ...BRANDING_KEYS]));

  const section = (keys: ProfileKey[], children: ReactNode) => (
    <ProfileSection
      businessId={businessId}
      isAdmin={isAdmin}
      keys={keys}
      values={values}
      saved={saved}
      saving={saving}
      setSaving={setSaving}
      onSaved={(patch) => setSaved((current) => ({ ...current, ...patch }))}
      onDiscard={() => set(pick(saved, keys))}
    >
      {children}
    </ProfileSection>
  );

  return (
    <SettingsTabs
      ariaLabel="Business profile sections"
      tabs={[
        {
          value: "details",
          label: "Details",
          content: section(DETAILS_KEYS, <DetailsFields values={values} set={set} disabled={!isAdmin} />),
        },
        {
          value: "contact",
          label: "Contact & address",
          content: section(CONTACT_KEYS, <ContactFields values={values} set={set} disabled={!isAdmin} />),
        },
        {
          value: "branding",
          label: "Branding",
          content: section(
            BRANDING_KEYS,
            <BrandingFields values={values} set={set} disabled={!isAdmin} />,
          ),
        },
        { value: "regional", label: "Regional formats", content: regional },
      ]}
    />
  );
}

function ProfileSection({
  businessId,
  isAdmin,
  keys,
  values,
  saved,
  saving,
  setSaving,
  onSaved,
  onDiscard,
  children,
}: {
  businessId: string;
  isAdmin: boolean;
  keys: ProfileKey[];
  values: BusinessProfileInput;
  saved: BusinessProfileInput;
  saving: boolean;
  setSaving: (saving: boolean) => void;
  onSaved: (patch: Partial<BusinessProfileInput>) => void;
  onDiscard: () => void;
  children: ReactNode;
}) {
  const [serverError, setServerError] = useState("");
  const isDirty = changed(values, saved, keys);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin || saving) return;

    const patch = pick(values, keys);
    setSaving(true);
    setServerError("");

    // The action takes the whole profile: send this tab's fields on top of the
    // last-saved values so the other tabs' fields stay as they are.
    const res = await updateBusinessProfileAction(businessId, { ...saved, ...patch });
    setSaving(false);

    if (res.error) {
      // Name the field when the server says which one is wrong.
      const fieldMessage = res.fieldErrors ? Object.values(res.fieldErrors).flat().find(Boolean) : undefined;
      const message = fieldMessage ?? res.error;
      setServerError(message);
      toast.error(message);
    } else {
      onSaved(patch);
      toast.success(res.vatEmirate ? `Business profile updated. VAT emirate changed to ${res.vatEmirate} too` : "Business profile updated");
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-8 max-w-4xl">
      {!isAdmin && (
        <Callout tone="info">
          Only administrators can change the business profile.
        </Callout>
      )}
      {children}

      {serverError && <FormError message={serverError} />}

      {isAdmin && (
        <SaveBar
          dirty={isDirty}
          saving={saving}
          onDiscard={() => {
            onDiscard();
            setServerError("");
          }}
        />
      )}
    </form>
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

        <FormField label="Legal name" htmlFor="legalName">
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

"use client";

import { useState, type ReactNode } from "react";
import { Building2, Mail, MapPin, Image as ImageIcon } from "lucide-react";
import { toast } from "@/lib/toast";
import { SaveBar } from "@/components/ui/save-bar";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/ui/form-field";
import { Callout } from "@/components/ui/callout";
import { FormError } from "@/components/form-error";
import { SettingsTabs } from "@/components/settings-tabs";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { updateBusinessProfileAction } from "./actions";
import { LogoField } from "./logo-field";
import type { BusinessProfileInput } from "./business-profile-input";
import type { ResolvedBusinessProfile } from "./business-profile-service";
import { Select } from "@/components/ui/select";
import { COUNTRY_OPTIONS, EMIRATE_OPTIONS, countries, emirateLabel, parseEmirate } from "@/modules/einvoicing/domain/codelists";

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
            <BrandingFields values={values} set={set} disabled={!isAdmin} baseCurrency={initial.baseCurrency} />,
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
      toast.success("Business profile updated.");
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-8 max-w-4xl">
      {!isAdmin && (
        <Callout tone="info">
          Read-only view — only business administrators can modify company profile and branding settings.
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
  return (
    <SectionCard icon={Building2} title="Legal & brand identity">
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="Trading / brand name" htmlFor="tradingName">
          <Input
            id="tradingName"
            placeholder="e.g. Acme Global"
            value={values.tradingName}
            onChange={(e) => set({ tradingName: e.target.value })}
            disabled={disabled}
          />
        </FormField>

        <FormField label="Legal registered name" htmlFor="legalName">
          <Input
            id="legalName"
            placeholder="e.g. Acme Trading FZ-LLC"
            value={values.legalName}
            onChange={(e) => set({ legalName: e.target.value })}
            disabled={disabled}
          />
        </FormField>

        <FormField label="Tax registration number (TRN / VAT ID)" htmlFor="taxId">
          <Input
            id="taxId"
            placeholder="e.g. 100234567800003"
            value={values.taxId}
            onChange={(e) => set({ taxId: e.target.value })}
            disabled={disabled}
          />
        </FormField>

        <FormField label="Trade license / registration number" htmlFor="companyRegistrationNumber">
          <Input
            id="companyRegistrationNumber"
            placeholder="e.g. CN-1234567"
            value={values.companyRegistrationNumber}
            onChange={(e) => set({ companyRegistrationNumber: e.target.value })}
            disabled={disabled}
          />
        </FormField>

        <details className="sm:col-span-2 group rounded-md border border-border/70 bg-surface px-4 py-3">
          <summary className="cursor-pointer text-xs font-semibold text-muted-foreground hover:text-foreground select-none">
            UAE Payroll &amp; WPS Identifiers <span className="font-normal">(optional — used for MOHRE Wage Protection SIF files)</span>
          </summary>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <FormField label="MOL / MOHRE establishment ID (13 digits)" htmlFor="molEstablishmentId">
              <Input
                id="molEstablishmentId"
                placeholder="e.g. 1234567890123"
                value={values.molEstablishmentId}
                onChange={(e) => set({ molEstablishmentId: e.target.value })}
                disabled={disabled}
              />
            </FormField>

            <FormField label="WPS bank routing code (9 digits)" htmlFor="wpsBankRoutingCode">
              <Input
                id="wpsBankRoutingCode"
                placeholder="e.g. 303100001"
                value={values.wpsBankRoutingCode}
                onChange={(e) => set({ wpsBankRoutingCode: e.target.value })}
                disabled={disabled}
              />
            </FormField>
          </div>
        </details>
      </div>
    </SectionCard>
  );
}

function ContactFields({ values, set, disabled }: FieldsProps) {
  const isUae = values.countryCode === "AE";
  return (
    <>
      <SectionCard icon={Mail} title="Contact information">
        <div className="grid gap-4 sm:grid-cols-3">
          <FormField label="Official business email" htmlFor="email">
            <Input
              id="email"
              type="email"
              placeholder="billing@example.com"
              value={values.email}
              onChange={(e) => set({ email: e.target.value })}
              disabled={disabled}
            />
          </FormField>

          <FormField label="Phone number" htmlFor="phone">
            <Input
              id="phone"
              type="tel"
              placeholder="+971 4 123 4567"
              value={values.phone}
              onChange={(e) => set({ phone: e.target.value })}
              disabled={disabled}
            />
          </FormField>

          <FormField label="Website URL" htmlFor="website">
            <Input
              id="website"
              placeholder="https://example.com"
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
              placeholder="Building, suite, street name"
              value={values.addressLine1}
              onChange={(e) => set({ addressLine1: e.target.value })}
              disabled={disabled}
            />
          </FormField>

          <FormField label="Address line 2 (optional)" htmlFor="addressLine2" className="sm:col-span-2">
            <Input
              id="addressLine2"
              placeholder="Floor, area, landmark"
              value={values.addressLine2}
              onChange={(e) => set({ addressLine2: e.target.value })}
              disabled={disabled}
            />
          </FormField>

          <FormField label="City" htmlFor="city">
            <Input
              id="city"
              placeholder="e.g. Dubai"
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
              placeholder="e.g. P.O. Box 12345"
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

function BrandingFields({ values, set, disabled, baseCurrency }: FieldsProps & { baseCurrency: string }) {
  const displayName = values.tradingName || values.legalName || "Your company";
  return (
    <>
      <SectionCard icon={ImageIcon} title="Branding & logo">
        <LogoField value={values.logoUrl ?? ""} onChange={(logoUrl) => set({ logoUrl })} disabled={disabled} />
      </SectionCard>

      {/* Live letterhead preview, built from every tab's current values */}
      <details className="group rounded-lg border border-border bg-surface-raised shadow-xs transition-all">
        <summary className="flex cursor-pointer items-center justify-between px-5 py-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground select-none list-none [&::-webkit-details-marker]:hidden">
          <div className="flex items-center gap-2">
            <span className="transition-transform group-open:rotate-90 text-xs">▸</span>
            <span>Live document letterhead preview</span>
          </div>
          <span className="text-xs font-normal normal-case text-muted-foreground">
            {displayName} · {baseCurrency}
          </span>
        </summary>
        <div className="border-t border-border p-5 pt-4">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
            <div className="space-y-1">
              <div className="flex items-center gap-3">
                {values.logoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={values.logoUrl}
                    alt={displayName}
                    className="h-10 max-w-[140px] object-contain"
                    onError={(e) => {
                      (e.target as HTMLImageElement).style.display = "none";
                    }}
                  />
                ) : (
                  <div className="grid size-10 place-items-center rounded-md bg-primary/10 text-primary font-bold">
                    {displayName.slice(0, 2).toUpperCase()}
                  </div>
                )}
                <div>
                  <h3 className="text-lg font-bold text-foreground">{displayName}</h3>
                  {values.legalName && values.legalName !== values.tradingName && (
                    <p className="text-xs text-muted-foreground">{values.legalName}</p>
                  )}
                </div>
              </div>
              <div className="mt-2 text-xs text-muted-foreground space-y-0.5">
                {(values.addressLine1 || values.city) && (
                  <p>
                    {[values.addressLine1, values.addressLine2, values.city, emirateLabel(values.stateOrEmirate), values.postalCode, values.country]
                      .filter(Boolean)
                      .join(", ")}
                  </p>
                )}
                <div className="flex flex-wrap gap-x-4 gap-y-0.5">
                  {values.taxId && <span><strong>TRN:</strong> {values.taxId}</span>}
                  {values.companyRegistrationNumber && <span><strong>Reg:</strong> {values.companyRegistrationNumber}</span>}
                  {values.email && <span>{values.email}</span>}
                  {values.phone && <span>{values.phone}</span>}
                  {values.website && <span>{values.website}</span>}
                </div>
              </div>
            </div>
            <div className="text-right">
              <span className="inline-block rounded-md bg-surface-muted px-2.5 py-1 text-xs font-semibold text-foreground">
                Base Currency: {baseCurrency}
              </span>
            </div>
          </div>
        </div>
      </details>
    </>
  );
}

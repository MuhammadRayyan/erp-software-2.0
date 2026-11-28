"use client";

import { useState } from "react";
import { Building2, Mail, MapPin, Image as ImageIcon, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormError } from "@/components/form-error";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { updateBusinessProfileAction } from "./actions";
import type { BusinessProfileInput } from "./business-profile-input";
import type { ResolvedBusinessProfile } from "./business-profile-service";
import { SelectNative } from "@/components/ui/select-native";
import { COUNTRY_OPTIONS, EMIRATE_OPTIONS, countries, emirateLabel, parseEmirate } from "@/modules/einvoicing/domain/codelists";


export function BusinessProfileForm({
  businessId,
  initial,
  isAdmin,
}: {
  businessId: string;
  initial: ResolvedBusinessProfile;
  isAdmin: boolean;
}) {
  const initialSnapshot: BusinessProfileInput = {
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
  const [savedValues, setSavedValues] = useState<BusinessProfileInput>(initialSnapshot);
  const [values, setValues] = useState<BusinessProfileInput>(initialSnapshot);

  const isDirty = (Object.keys(savedValues) as (keyof BusinessProfileInput)[]).some(
    (key) => values[key] !== savedValues[key],
  );
  useUnsavedChanges(isAdmin && isDirty);

  const [serverError, setServerError] = useState("");
  const [pending, setPending] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin) return;

    setPending(true);
    setServerError("");

    const res = await updateBusinessProfileAction(businessId, values);
    setPending(false);

    if (res.error) {
      setServerError(res.error);
      toast.error(res.error);
    } else {
      setSavedValues(values);
      toast.success("Business profile and organization branding updated.");
    }
  }

  const displayName = values.tradingName || values.legalName || "Your Company";

  return (
    <form onSubmit={handleSubmit} className="space-y-8 max-w-4xl">
      {!isAdmin && (
        <div role="status" className="rounded-lg border border-border bg-surface-muted/40 px-4 py-3 text-xs text-muted-foreground">
          Read-only view — only business administrators can modify company profile and branding settings.
        </div>
      )}
      {/* Live Letterhead Preview Card */}
      <details className="group rounded-lg border border-border bg-surface-raised shadow-xs transition-all">
        <summary className="flex cursor-pointer items-center justify-between px-5 py-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground select-none list-none [&::-webkit-details-marker]:hidden">
          <div className="flex items-center gap-2">
            <span className="transition-transform group-open:rotate-90 text-xs">▸</span>
            <span>Live Document Letterhead Preview</span>
          </div>
          <span className="text-xs font-normal normal-case text-muted-foreground">
            {displayName} · {initial.baseCurrency}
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
                Base Currency: {initial.baseCurrency}
              </span>
            </div>
          </div>
        </div>
      </details>

      {/* Section 1: Business Identity */}
      <section className="rounded-lg border border-border bg-surface-raised p-6 shadow-xs space-y-4">
        <div className="flex items-center gap-2 border-b border-border pb-3">
          <Building2 className="size-4 text-primary" />
          <h2 className="text-base font-semibold text-foreground">Legal & Brand Identity</h2>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="tradingName">Trading / Brand Name</Label>
            <Input
              id="tradingName"
              placeholder="e.g. Acme Global"
              value={values.tradingName}
              onChange={(e) => setValues({ ...values, tradingName: e.target.value })}
              disabled={!isAdmin}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="legalName">Legal Registered Name</Label>
            <Input
              id="legalName"
              placeholder="e.g. Acme Trading FZ-LLC"
              value={values.legalName}
              onChange={(e) => setValues({ ...values, legalName: e.target.value })}
              disabled={!isAdmin}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="taxId">Tax Registration Number (TRN / VAT ID)</Label>
            <Input
              id="taxId"
              placeholder="e.g. 100234567800003"
              value={values.taxId}
              onChange={(e) => setValues({ ...values, taxId: e.target.value })}
              disabled={!isAdmin}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="companyRegistrationNumber">Trade License / Registration Number</Label>
            <Input
              id="companyRegistrationNumber"
              placeholder="e.g. CN-1234567"
              value={values.companyRegistrationNumber}
              onChange={(e) => setValues({ ...values, companyRegistrationNumber: e.target.value })}
              disabled={!isAdmin}
            />
          </div>

          <details className="sm:col-span-2 group rounded-md border border-border/70 bg-surface px-4 py-3">
            <summary className="cursor-pointer text-xs font-semibold text-muted-foreground hover:text-foreground select-none">
              UAE Payroll &amp; WPS Identifiers <span className="font-normal">(optional — used for MOHRE Wage Protection SIF files)</span>
            </summary>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="molEstablishmentId">MOL / MOHRE Establishment ID (13 digits)</Label>
                <Input
                  id="molEstablishmentId"
                  placeholder="e.g. 1234567890123"
                  value={values.molEstablishmentId}
                  onChange={(e) => setValues({ ...values, molEstablishmentId: e.target.value })}
                  disabled={!isAdmin}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="wpsBankRoutingCode">WPS Bank Routing Code (9 digits)</Label>
                <Input
                  id="wpsBankRoutingCode"
                  placeholder="e.g. 303100001"
                  value={values.wpsBankRoutingCode}
                  onChange={(e) => setValues({ ...values, wpsBankRoutingCode: e.target.value })}
                  disabled={!isAdmin}
                />
              </div>
            </div>
          </details>
        </div>
      </section>

      {/* Section 2: Contact Information */}
      <section className="rounded-lg border border-border bg-surface-raised p-6 shadow-xs space-y-4">
        <div className="flex items-center gap-2 border-b border-border pb-3">
          <Mail className="size-4 text-primary" />
          <h2 className="text-base font-semibold text-foreground">Contact Information</h2>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="email">Official Business Email</Label>
            <Input
              id="email"
              type="email"
              placeholder="billing@example.com"
              value={values.email}
              onChange={(e) => setValues({ ...values, email: e.target.value })}
              disabled={!isAdmin}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="phone">Phone Number</Label>
            <Input
              id="phone"
              type="tel"
              placeholder="+971 4 123 4567"
              value={values.phone}
              onChange={(e) => setValues({ ...values, phone: e.target.value })}
              disabled={!isAdmin}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="website">Website URL</Label>
            <Input
              id="website"
              placeholder="https://example.com"
              value={values.website}
              onChange={(e) => setValues({ ...values, website: e.target.value })}
              disabled={!isAdmin}
            />
          </div>
        </div>
      </section>

      {/* Section 3: Registered Address */}
      <section className="rounded-lg border border-border bg-surface-raised p-6 shadow-xs space-y-4">
        <div className="flex items-center gap-2 border-b border-border pb-3">
          <MapPin className="size-4 text-primary" />
          <h2 className="text-base font-semibold text-foreground">Registered Address</h2>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2 space-y-1.5">
            <Label htmlFor="addressLine1">Address Line 1</Label>
            <Input
              id="addressLine1"
              placeholder="Building, Suite, Street name"
              value={values.addressLine1}
              onChange={(e) => setValues({ ...values, addressLine1: e.target.value })}
              disabled={!isAdmin}
            />
          </div>

          <div className="sm:col-span-2 space-y-1.5">
            <Label htmlFor="addressLine2">Address Line 2 (Optional)</Label>
            <Input
              id="addressLine2"
              placeholder="Floor, Area, Landmark"
              value={values.addressLine2}
              onChange={(e) => setValues({ ...values, addressLine2: e.target.value })}
              disabled={!isAdmin}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="city">City</Label>
            <Input
              id="city"
              placeholder="e.g. Dubai"
              value={values.city}
              onChange={(e) => setValues({ ...values, city: e.target.value })}
              disabled={!isAdmin}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="stateOrEmirate">{values.countryCode === "AE" ? "Emirate" : "State / Province"}</Label>
            {values.countryCode === "AE" ? (
              <SelectNative
                id="stateOrEmirate"
                value={parseEmirate(values.stateOrEmirate) ?? ""}
                onChange={(e) => setValues({ ...values, stateOrEmirate: e.target.value })}
                disabled={!isAdmin}
              >
                <option value="">Choose emirate</option>
                {EMIRATE_OPTIONS.map((e) => <option key={e.value} value={e.value}>{e.label}</option>)}
              </SelectNative>
            ) : (
              <Input
                id="stateOrEmirate"
                value={values.stateOrEmirate}
                onChange={(e) => setValues({ ...values, stateOrEmirate: e.target.value })}
                disabled={!isAdmin}
              />
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="postalCode">Postal Code / P.O. Box</Label>
            <Input
              id="postalCode"
              placeholder="e.g. P.O. Box 12345"
              value={values.postalCode}
              onChange={(e) => setValues({ ...values, postalCode: e.target.value })}
              disabled={!isAdmin}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="country">Country</Label>
            <SelectNative
              id="country"
              value={values.countryCode}
              onChange={(e) => setValues({
                ...values,
                countryCode: e.target.value,
                country: countries.name(e.target.value) ?? e.target.value,
                stateOrEmirate: e.target.value === "AE" ? (parseEmirate(values.stateOrEmirate) ?? "") : values.stateOrEmirate,
              })}
              disabled={!isAdmin}
            >
              {COUNTRY_OPTIONS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </SelectNative>
          </div>
        </div>
      </section>

      {/* Section 4: Branding & Logo */}
      <section className="rounded-lg border border-border bg-surface-raised p-6 shadow-xs space-y-4">
        <div className="flex items-center gap-2 border-b border-border pb-3">
          <ImageIcon className="size-4 text-primary" />
          <h2 className="text-base font-semibold text-foreground">Branding & Logo URL</h2>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="logoUrl">Company Logo URL</Label>
          <Input
            id="logoUrl"
            type="url"
            placeholder="https://example.com/logo.png"
            value={values.logoUrl}
            onChange={(e) => setValues({ ...values, logoUrl: e.target.value })}
            disabled={!isAdmin}
          />
          <p className="text-xs text-muted-foreground">
            Direct image link (PNG, JPG, or SVG) used on generated PDFs, print headers, and document templates.
          </p>
        </div>
      </section>

      {serverError && <FormError message={serverError} />}

      {isAdmin && (
        <div className="flex justify-end gap-3 pt-2">
          <Button permission={"save"} type="submit" disabled={pending}>
            {pending && <LoaderCircle className="size-4 animate-spin mr-1.5" />}
            Save Business Profile
          </Button>
        </div>
      )}
    </form>
  );
}

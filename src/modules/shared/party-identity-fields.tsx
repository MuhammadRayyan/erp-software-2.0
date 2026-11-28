"use client";

import { useWatch, type FieldErrors, type FieldValues, type UseFormReturn } from "react-hook-form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectNative } from "@/components/ui/select-native";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps } from "@/lib/form-errors";
import {
  COUNTRY_OPTIONS,
  EMIRATE_OPTIONS,
  LEGAL_REGISTRATION_TYPES,
  PREDEFINED_BUYER_ENDPOINTS,
  UAE_ENDPOINT_SCHEME,
  endpointFromTrn,
} from "@/modules/einvoicing/domain/codelists";

// Customer and supplier forms have different value types; both carry the
// shared party identity fields these components bind to.
type PartyForm = UseFormReturn<any>;
// Callers pass their own typed form; the field names used here exist on both.
type AnyPartyForm<T extends FieldValues> = UseFormReturn<T, any, any>;
const asPartyForm = <T extends FieldValues>(form: AnyPartyForm<T>) => form as unknown as PartyForm;

const optional = <span className="font-normal text-muted-foreground">(optional)</span>;

function messageOf(errors: FieldErrors, name: string) {
  const error = errors[name];
  return typeof error?.message === "string" ? error.message : undefined;
}

function TextField({ form, name, label, placeholder, className, maxLength }: { form: PartyForm; name: string; label: React.ReactNode; placeholder?: string; className?: string; maxLength?: number }) {
  const { register, formState: { errors } } = form;
  return (
    <div className={`space-y-1.5 ${className ?? ""}`}>
      <Label htmlFor={name}>{label}</Label>
      <Input id={name} placeholder={placeholder} maxLength={maxLength} {...register(name)} {...fieldErrorProps(name, errors[name] as any)} />
      <FieldError name={name} message={messageOf(errors, name)} />
    </div>
  );
}

/** TRN and legal name: the tax identity block shared by customers and suppliers. */
export function PartyTaxFields<T extends FieldValues>({ form: typedForm }: { form: AnyPartyForm<T> }) {
  const form = asPartyForm(typedForm);
  const countryCode = useWatch({ control: form.control, name: "countryCode" }) as string | undefined;
  const isUae = !countryCode || countryCode === "AE";
  return (
    <>
      <TextField form={form} name="trn" label={<>{isUae ? "TRN" : "Tax ID"} {optional}</>} placeholder={isUae ? "15 digits, e.g. 100123456700003" : undefined} />
      <TextField form={form} name="legalName" label={<>Legal name {optional}</>} placeholder="Only if different from the name above" />
    </>
  );
}

/** Structured address. The emirate is a picker when the country is the UAE. */
export function PartyAddressFields<T extends FieldValues>({ form: typedForm }: { form: AnyPartyForm<T> }) {
  const form = asPartyForm(typedForm);
  const { register, formState: { errors } } = form;
  const countryCode = useWatch({ control: form.control, name: "countryCode" }) as string | undefined;
  const isUae = countryCode === "AE";
  return (
    <div className="grid gap-5 sm:grid-cols-2">
      <TextField form={form} name="addressLine1" label={<>Address line 1 {optional}</>} placeholder="Building, street" className="sm:col-span-2" />
      <TextField form={form} name="addressLine2" label={<>Address line 2 {optional}</>} placeholder="Area, P.O. Box" className="sm:col-span-2" />
      <TextField form={form} name="city" label={<>City {optional}</>} />
      <div className="space-y-1.5">
        <Label htmlFor="countryCode">Country</Label>
        <SelectNative id="countryCode" {...register("countryCode")} {...fieldErrorProps("countryCode", errors.countryCode as any)}>
          <option value="">Not specified</option>
          {COUNTRY_OPTIONS.map((country) => <option key={country.value} value={country.value}>{country.label}</option>)}
        </SelectNative>
        <FieldError name="countryCode" message={messageOf(errors, "countryCode")} />
      </div>
      {isUae ? (
        <div className="space-y-1.5">
          <Label htmlFor="countrySubdivision">Emirate {optional}</Label>
          <SelectNative id="countrySubdivision" {...register("countrySubdivision")} {...fieldErrorProps("countrySubdivision", errors.countrySubdivision as any)}>
            <option value="">Not specified</option>
            {EMIRATE_OPTIONS.map((emirate) => <option key={emirate.value} value={emirate.value}>{emirate.label}</option>)}
          </SelectNative>
          <FieldError name="countrySubdivision" message={messageOf(errors, "countrySubdivision")} />
        </div>
      ) : (
        <TextField form={form} name="countrySubdivision" label={<>State / region {optional}</>} />
      )}
      <TextField form={form} name="postalCode" label={<>Postal code {optional}</>} maxLength={20} />
    </div>
  );
}

/**
 * Fields that only matter for UAE e-invoicing (Peppol PINT AE). Everything
 * else on an e-invoice comes from the shared fields above.
 */
export function PartyEInvoicingFields<T extends FieldValues>({ form: typedForm, party }: { form: AnyPartyForm<T>; party: "customer" | "supplier" }) {
  const form = asPartyForm(typedForm);
  const { register, setValue, formState: { errors } } = form;
  const trn = useWatch({ control: form.control, name: "trn" }) as string | undefined;
  const derived = endpointFromTrn(trn);
  return (
    <div className="grid gap-5 sm:grid-cols-2">
      <TextField form={form} name="legalRegistrationIdentifier" label={<>Legal registration number {optional}</>} placeholder="e.g. trade licence number" />
      <div className="space-y-1.5">
        <Label htmlFor="legalRegistrationType">Registration type {optional}</Label>
        <SelectNative id="legalRegistrationType" {...register("legalRegistrationType")} {...fieldErrorProps("legalRegistrationType", errors.legalRegistrationType as any)}>
          <option value="">Not specified</option>
          {LEGAL_REGISTRATION_TYPES.filter((type) => party === "customer" || (type.parties as readonly string[]).includes("seller")).map((type) => <option key={type.code} value={type.code}>{type.name}</option>)}
        </SelectNative>
        <FieldError name="legalRegistrationType" message={messageOf(errors, "legalRegistrationType")} />
      </div>
      <TextField form={form} name="legalRegistrationAuthority" label={<>Issuing authority {optional}</>} placeholder="e.g. Dubai DET; issuing country for a passport" className="sm:col-span-2" />
      <TextField form={form} name="electronicAddressScheme" label={<>Electronic address scheme {optional}</>} placeholder={derived ? `Auto: ${UAE_ENDPOINT_SCHEME}` : UAE_ENDPOINT_SCHEME} maxLength={10} />
      <TextField form={form} name="electronicAddress" label={<>Electronic address {optional}</>} placeholder={derived ? `Auto from TRN: ${derived}` : "Peppol participant ID"} />
      {party === "customer" && (
        <div className="flex flex-wrap items-center gap-2 sm:col-span-2 text-xs text-muted-foreground">
          <span>Leave empty to use the TIN from the TRN. Special cases:</span>
          {PREDEFINED_BUYER_ENDPOINTS.map((endpoint) => (
            <Button
              key={endpoint.value}
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => {
                setValue("electronicAddressScheme", UAE_ENDPOINT_SCHEME, { shouldDirty: true });
                setValue("electronicAddress", endpoint.value, { shouldDirty: true });
              }}
            >
              {endpoint.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

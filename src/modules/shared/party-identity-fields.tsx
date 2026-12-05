"use client";

import { Controller, useWatch, type FieldErrors, type FieldValues, type UseFormReturn } from "react-hook-form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormSelect } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field-error";
import { InfoTip } from "@/components/ui/info-tip";
import { Combobox } from "@/components/ui/combobox";
import { fieldErrorId, fieldErrorProps } from "@/lib/form-errors";
import {
  COUNTRY_OPTIONS,
  EMIRATE_OPTIONS,
  LEGAL_REGISTRATION_TYPES,
  PREDEFINED_BUYER_ENDPOINTS,
  UAE_ENDPOINT_SCHEME,
} from "@/modules/einvoicing/domain/codelists";
import { UAE_ISSUING_AUTHORITIES } from "@/modules/einvoicing/domain/codelists/issuing-authorities";

/** Fields rendered by `PartyEInvoicingFields`; forms open that section when one of them has an error. */
export const PARTY_EINVOICING_FIELDS = [
  "legalRegistrationIdentifier",
  "legalRegistrationType",
  "legalRegistrationAuthority",
  "electronicAddress",
  "electronicAddressScheme",
  "buyerReference",
  "einvoicePartyKind",
] as const;

/** True when any of the given error keys belongs to the e-invoicing section. */
export function hasEInvoicingError(errorKeys: Iterable<string>) {
  for (const key of errorKeys) if ((PARTY_EINVOICING_FIELDS as readonly string[]).includes(key)) return true;
  return false;
}

// Customer and supplier forms have different value types; both carry the
// shared party identity fields these components bind to.
type PartyForm = UseFormReturn<any>;
// Callers pass their own typed form; the field names used here exist on both.
type AnyPartyForm<T extends FieldValues> = UseFormReturn<T, any, any>;
const asPartyForm = <T extends FieldValues>(form: AnyPartyForm<T>) => form as unknown as PartyForm;

const NOT_SPECIFIED = { value: "", label: "Not specified" };
const COUNTRY_SELECT_OPTIONS = [NOT_SPECIFIED, ...COUNTRY_OPTIONS.map((country) => ({ value: country.value, label: country.label }))];
const EMIRATE_SELECT_OPTIONS = [NOT_SPECIFIED, ...EMIRATE_OPTIONS.map((emirate) => ({ value: emirate.value, label: emirate.label }))];

const optional = <span className="font-normal text-muted-foreground">(optional)</span>;

function messageOf(errors: FieldErrors, name: string) {
  const error = errors[name];
  return typeof error?.message === "string" ? error.message : undefined;
}

function TextField({ form, name, label, info, className, maxLength, inputMode }: { form: PartyForm; name: string; label: React.ReactNode; info?: React.ReactNode; className?: string; maxLength?: number; inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"] }) {
  const { register, formState: { errors } } = form;
  return (
    <div className={`space-y-1.5 ${className ?? ""}`}>
      {info ? (
        <div className="flex items-center gap-1.5"><Label htmlFor={name}>{label}</Label>{info}</div>
      ) : (
        <Label htmlFor={name}>{label}</Label>
      )}
      <Input id={name} maxLength={maxLength} inputMode={inputMode} {...register(name)} {...fieldErrorProps(name, errors[name] as any)} />
      <FieldError name={name} message={messageOf(errors, name)} />
    </div>
  );
}

/** TRN (or a foreign tax id): the tax identity shared by customers and suppliers. */
export function PartyTaxFields<T extends FieldValues>({ form: typedForm }: { form: AnyPartyForm<T> }) {
  const form = asPartyForm(typedForm);
  const countryCode = useWatch({ control: form.control, name: "countryCode" }) as string | undefined;
  const isUae = !countryCode || countryCode === "AE";
  return <TextField form={form} name="trn" label={<>{isUae ? "TRN" : "Tax ID"} {optional}</>} />;
}

/** Structured address. The emirate is a picker when the country is the UAE. */
export function PartyAddressFields<T extends FieldValues>({ form: typedForm }: { form: AnyPartyForm<T> }) {
  const form = asPartyForm(typedForm);
  const { formState: { errors } } = form;
  const countryCode = useWatch({ control: form.control, name: "countryCode" }) as string | undefined;
  const isUae = countryCode === "AE";
  return (
    <div className="grid gap-5 sm:grid-cols-2">
      <TextField form={form} name="addressLine1" label={<>Address line 1 {optional}</>} className="sm:col-span-2" />
      <TextField form={form} name="addressLine2" label={<>Address line 2 {optional}</>} className="sm:col-span-2" />
      <TextField form={form} name="city" label={<>City {optional}</>} />
      <div className="space-y-1.5">
        <Label htmlFor="countryCode">Country</Label>
        <FormSelect searchable control={form.control} name="countryCode" id="countryCode" ariaLabel="Country" options={COUNTRY_SELECT_OPTIONS} ariaDescribedBy={errors.countryCode ? fieldErrorId("countryCode") : undefined} />
        <FieldError name="countryCode" message={messageOf(errors, "countryCode")} />
      </div>
      {isUae ? (
        <div className="space-y-1.5">
          <Label htmlFor="countrySubdivision">Emirate {optional}</Label>
          <FormSelect control={form.control} name="countrySubdivision" id="countrySubdivision" ariaLabel="Emirate (optional)" options={EMIRATE_SELECT_OPTIONS} ariaDescribedBy={errors.countrySubdivision ? fieldErrorId("countrySubdivision") : undefined} />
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
  const { setValue, formState: { errors } } = form;
  const who = party === "customer" ? "customer" : "supplier";
  return (
    <div className="grid gap-5 sm:grid-cols-2">
      <TextField form={form} name="legalRegistrationIdentifier" label={<>Legal registration number {optional}</>} />
      <div className="space-y-1.5">
        <Label htmlFor="legalRegistrationType">Registration type {optional}</Label>
        <FormSelect
          control={form.control}
          name="legalRegistrationType"
          id="legalRegistrationType"
          ariaLabel="Registration type (optional)"
          options={[NOT_SPECIFIED, ...LEGAL_REGISTRATION_TYPES.filter((type) => party === "customer" || (type.parties as readonly string[]).includes("seller")).map((type) => ({ value: type.code, label: type.name }))]}
          ariaDescribedBy={errors.legalRegistrationType ? fieldErrorId("legalRegistrationType") : undefined}
        />
        <FieldError name="legalRegistrationType" message={messageOf(errors, "legalRegistrationType")} />
      </div>
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5">
          <Label htmlFor="legalRegistrationAuthority">Issuing authority {optional}</Label>
          <InfoTip label="About issuing authority">Pick from the list, or type one that is not listed and choose &quot;Use&quot;. For a passport, type the issuing country.</InfoTip>
        </div>
        <Controller
          control={form.control}
          name="legalRegistrationAuthority"
          render={({ field }) => {
            const current = (field.value as string | undefined) ?? "";
            const options = [...(current && !(UAE_ISSUING_AUTHORITIES as readonly string[]).includes(current) ? [current] : []), ...UAE_ISSUING_AUTHORITIES]
              .map((authority) => ({ value: authority, label: authority }));
            return (
              <Combobox
                id="legalRegistrationAuthority"
                ref={field.ref}
                options={options}
                value={current}
                onValueChange={(value) => field.onChange(value)}
                placeholder="Not specified"
                allowClear
                clearLabel="Not specified"
                emptyText="Not in the list."
                createAction={{ label: "Use", requiresQuery: true, onTrigger: (query) => { if (query) field.onChange(query.slice(0, 80)); } }}
                ariaInvalid={Boolean(errors.legalRegistrationAuthority)}
                ariaDescribedBy={errors.legalRegistrationAuthority ? fieldErrorId("legalRegistrationAuthority") : undefined}
              />
            );
          }}
        />
        <FieldError name="legalRegistrationAuthority" message={messageOf(errors, "legalRegistrationAuthority")} />
      </div>
      <TextField
        form={form}
        name="electronicAddress"
        label={<>TIN No. {optional}</>}
        inputMode="numeric"
        maxLength={80}
        info={<InfoTip label="About TIN No.">The {who}&apos;s e-invoicing address: the 10-digit TIN, which is the first 10 digits of the TRN. Leave empty to take it from the TRN automatically.</InfoTip>}
      />
      {party === "customer" && (
        <div className="flex flex-wrap items-center gap-2 sm:col-span-2 text-xs text-muted-foreground">
          <span className="flex items-center gap-1">
            Special cases
            <InfoTip label="About special cases">
              Fills TIN No. with a placeholder when the customer has no UAE e-invoicing address. Deemed supply: VAT is due although nothing was sold, such as free gifts or samples, or business goods used privately. Buyer not on UAE e-invoicing: a UAE customer outside the system. Export: a foreign customer not on Peppol.
            </InfoTip>
          </span>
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

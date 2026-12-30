"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { Controller, useWatch, type FieldErrors, type FieldValues, type UseFormReturn } from "react-hook-form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormSelect } from "@/components/ui/select";
import { FieldError } from "@/components/ui/field-error";
import { InfoTip } from "@/components/ui/info-tip";
import { FormRevealField } from "@/components/ui/reveal-field";
import { fieldErrorId, fieldErrorProps } from "@/lib/form-errors";
import {
  BUYER_DELIVERY_OPTIONS,
  COUNTRY_OPTIONS,
  EMIRATE_OPTIONS,
  LEGAL_REGISTRATION_TYPES,
  UAE_ENDPOINT_SCHEME,
} from "@/modules/einvoicing/domain/codelists";
import { ELECTRONIC_ADDRESS_SCHEMES } from "@/modules/einvoicing/domain/codelists/generated/electronic-address-schemes";
import { emiratePintCode } from "@/modules/einvoicing/domain/codelists/emirates";
import { trnWarning } from "@/modules/tax/trn-validation";
import { IssuingAuthorityPicker } from "./issuing-authority-picker";

/** Fields rendered by `PartyEInvoicingFields`; forms open that section when one of them has an error. */
const PARTY_EINVOICING_FIELDS = [
  "legalRegistrationIdentifier",
  "legalRegistrationType",
  "legalRegistrationAuthority",
  "electronicAddress",
  "electronicAddressScheme",
  "tin",
  "einvoiceDelivery",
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

/** What e-invoices still need, by field: a line under each of them. Empty unless a form fills it (customers, while e-invoicing is on). */
const NeededContext = createContext<ReadonlyMap<string, ReactNode>>(new Map());
export const NeededForEInvoices = NeededContext.Provider;

function FieldNote({ form, name }: { form: PartyForm; name: string }) {
  const note = useContext(NeededContext).get(name);
  return note && !form.formState.errors[name] ? <p className="text-xs text-warning">{note}</p> : null;
}

const NOT_SPECIFIED = { value: "", label: "Not specified" };
const COUNTRY_SELECT_OPTIONS = [NOT_SPECIFIED, ...COUNTRY_OPTIONS.map((country) => ({ value: country.value, label: country.label }))];
const EMIRATE_SELECT_OPTIONS = [NOT_SPECIFIED, ...EMIRATE_OPTIONS.map((emirate) => ({ value: emirate.value, label: emirate.label }))];
const DELIVERY_SELECT_OPTIONS = BUYER_DELIVERY_OPTIONS.map((option) => ({ value: option.value, label: option.label }));
/** Peppol ID schemes; empty means the UAE TIN scheme (0235), which the save fills in. */
const SCHEME_SELECT_OPTIONS = [...ELECTRONIC_ADDRESS_SCHEMES]
  .sort((a, b) => (a.code === UAE_ENDPOINT_SCHEME ? -1 : b.code === UAE_ENDPOINT_SCHEME ? 1 : a.code.localeCompare(b.code)))
  .map((scheme) => ({ value: scheme.code, label: `${scheme.code} ${scheme.name}` }));


function messageOf(errors: FieldErrors, name: string) {
  const error = errors[name];
  return typeof error?.message === "string" ? error.message : undefined;
}

function TextField({ form, name, label, info, className, maxLength, inputMode, onChange, note }: { form: PartyForm; name: string; label: React.ReactNode; info?: React.ReactNode; className?: string; maxLength?: number; inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"]; onChange?: (value: string) => void; note?: ReactNode }) {
  const { register, formState: { errors } } = form;
  return (
    <div className={`space-y-1.5 ${className ?? ""}`}>
      {info ? (
        <div className="flex items-center gap-1.5"><Label htmlFor={name}>{label}</Label>{info}</div>
      ) : (
        <Label htmlFor={name}>{label}</Label>
      )}
      <Input id={name} maxLength={maxLength} inputMode={inputMode} {...register(name, onChange && { onChange: (event) => onChange(event.target.value) })} {...fieldErrorProps(name, errors[name] as any)} />
      <FieldError name={name} message={messageOf(errors, name)} />
      {note && !errors[name] ? <p className="text-xs text-warning">{note}</p> : <FieldNote form={form} name={name} />}
    </div>
  );
}

/** TRN (or a foreign tax id): the tax identity shared by customers and suppliers. */
export function PartyTaxFields<T extends FieldValues>({ form: typedForm }: { form: AnyPartyForm<T> }) {
  const form = asPartyForm(typedForm);
  const [countryCode, trn] = useWatch({ control: form.control, name: ["countryCode", "trn"] }) as (string | undefined)[];
  const isUae = !countryCode || countryCode === "AE";
  return <TextField form={form} name="trn" label={isUae ? "TRN" : "Tax ID"} note={isUae ? trnWarning(trn) : null} />;
}

/** Structured address. The emirate is a picker when the country is the UAE. */
export function PartyAddressFields<T extends FieldValues>({ form: typedForm }: { form: AnyPartyForm<T> }) {
  const form = asPartyForm(typedForm);
  const { formState: { errors } } = form;
  const countryCode = useWatch({ control: form.control, name: "countryCode" }) as string | undefined;
  const isUae = countryCode === "AE";
  return (
    <div className="grid gap-5 sm:grid-cols-2">
      <TextField form={form} name="addressLine1" label="Address line 1" className="sm:col-span-2" />
      <TextField form={form} name="addressLine2" label="Address line 2" className="sm:col-span-2" />
      <TextField form={form} name="city" label="City" />
      <div className="space-y-1.5">
        <Label htmlFor="countryCode">Country</Label>
        <FormSelect searchable control={form.control} name="countryCode" id="countryCode" ariaLabel="Country" options={COUNTRY_SELECT_OPTIONS} ariaDescribedBy={errors.countryCode ? fieldErrorId("countryCode") : undefined} />
        <FieldError name="countryCode" message={messageOf(errors, "countryCode")} />
        <FieldNote form={form} name="countryCode" />
      </div>
      {isUae ? (
        <div className="space-y-1.5">
          <Label htmlFor="countrySubdivision">Emirate</Label>
          <FormSelect control={form.control} name="countrySubdivision" id="countrySubdivision" ariaLabel="Emirate" options={EMIRATE_SELECT_OPTIONS} ariaDescribedBy={errors.countrySubdivision ? fieldErrorId("countrySubdivision") : undefined} />
          <FieldError name="countrySubdivision" message={messageOf(errors, "countrySubdivision")} />
          <FieldNote form={form} name="countrySubdivision" />
        </div>
      ) : (
        <TextField form={form} name="countrySubdivision" label="State / region" />
      )}
      <TextField form={form} name="postalCode" label="Postal code" maxLength={20} />
    </div>
  );
}

/**
 * Fields that only matter for UAE e-invoicing (Peppol PINT AE). Everything
 * else on an e-invoice comes from the shared fields above.
 */
export function PartyEInvoicingFields<T extends FieldValues>({ form: typedForm, party }: { form: AnyPartyForm<T>; party: "customer" | "supplier" }) {
  const form = asPartyForm(typedForm);
  const { formState: { errors }, getValues, setValue } = form;
  const [countryCode, emirate] = useWatch({ control: form.control, name: ["countryCode", "countrySubdivision"] }) as (string | undefined)[];
  /** A number is a trade licence until another type is chosen. */
  const numberTyped = (value: string) => {
    const type = getValues("legalRegistrationType");
    if (value.trim() ? !type : type === "TL") setValue("legalRegistrationType", value.trim() ? "TL" : "", { shouldDirty: true });
  };
  return (
    <div className="grid gap-5 sm:grid-cols-2">
      <TextField form={form} name="legalRegistrationIdentifier" label="Legal registration number" onChange={numberTyped} />
      <div className="space-y-1.5">
        <Label htmlFor="legalRegistrationType">Registration type</Label>
        <FormSelect
          control={form.control}
          name="legalRegistrationType"
          id="legalRegistrationType"
          ariaLabel="Registration type"
          options={[NOT_SPECIFIED, ...LEGAL_REGISTRATION_TYPES.filter((type) => party === "customer" || (type.parties as readonly string[]).includes("seller")).map((type) => ({ value: type.code, label: type.name }))]}
          ariaDescribedBy={errors.legalRegistrationType ? fieldErrorId("legalRegistrationType") : undefined}
        />
        <FieldError name="legalRegistrationType" message={messageOf(errors, "legalRegistrationType")} />
        <FieldNote form={form} name="legalRegistrationType" />
      </div>
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5">
          <Label htmlFor="legalRegistrationAuthority">Issuing authority</Label>
          <InfoTip label="About issuing authority">Pick from the list, or type one that is not listed and choose &quot;Use&quot;. For a passport, type the issuing country.</InfoTip>
        </div>
        <Controller
          control={form.control}
          name="legalRegistrationAuthority"
          render={({ field }) => (
            <IssuingAuthorityPicker
              id="legalRegistrationAuthority"
              ref={field.ref}
              value={(field.value as string | undefined) ?? ""}
              onChange={field.onChange}
              emirate={countryCode === "AE" ? emiratePintCode(emirate) : null}
              invalid={Boolean(errors.legalRegistrationAuthority)}
              describedBy={errors.legalRegistrationAuthority ? fieldErrorId("legalRegistrationAuthority") : undefined}
            />
          )}
        />
        <FieldError name="legalRegistrationAuthority" message={messageOf(errors, "legalRegistrationAuthority")} />
        <FieldNote form={form} name="legalRegistrationAuthority" />
      </div>
      {party === "supplier" ? (
        <TextField
          form={form}
          name="electronicAddress"
          label="TIN No."
          inputMode="numeric"
          maxLength={80}
          info={<InfoTip label="About TIN No.">The supplier&apos;s e-invoicing address: the 10-digit TIN, which is the first 10 digits of the TRN. Leave empty to take it from the TRN automatically.</InfoTip>}
        />
      ) : (
        <CustomerTinAndDelivery form={form} />
      )}
    </div>
  );
}

/**
 * Customer only: the buyer's TIN (UAE customers) or its own tax number (a
 * customer abroad), and whether it is on the UAE e-invoicing network. The
 * electronic address is derived from these; a Peppol ID entered here
 * overrides it on the UAE network (a foreign buyer, or another scheme).
 */
function CustomerTinAndDelivery({ form }: { form: PartyForm }) {
  const { register, formState: { errors } } = form;
  const countryCode = useWatch({ control: form.control, name: "countryCode" }) as string | undefined;
  const delivery = useWatch({ control: form.control, name: "einvoiceDelivery" }) as string | undefined;
  const isUae = !countryCode || countryCode === "AE";
  // Abroad there is one number, the Tax ID above. A second one from before stays in sight while it is there.
  const [ownNumber] = useState(Boolean(form.getValues("tin")));
  return (
    <>
      {isUae ? (
        <TextField
          form={form}
          name="tin"
          label="TIN"
          inputMode="numeric"
          maxLength={20}
          info={<InfoTip label="About TIN">Leave empty to use the first 10 digits of the TRN.</InfoTip>}
        />
      ) : ownNumber ? (
        <TextField form={form} name="tin" label="Tax number" maxLength={30} />
      ) : null}
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5">
          <Label htmlFor="einvoiceDelivery">E-invoice delivery</Label>
          <InfoTip label="About e-invoice delivery">
            Not on the network: the e-invoice is only reported to the FTA, so send the PDF as well.
          </InfoTip>
        </div>
        <FormSelect control={form.control} name="einvoiceDelivery" id="einvoiceDelivery" ariaLabel="E-invoice delivery" options={DELIVERY_SELECT_OPTIONS} />
      </div>
      {(delivery ?? "network") === "network" && (
        <FormRevealField
          control={form.control}
          setValue={form.setValue}
          names={["electronicAddress", "electronicAddressScheme"]}
          label="Peppol ID"
          className="sm:col-span-2"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <FormSelect
              searchable
              control={form.control}
              name="electronicAddressScheme"
              id="electronicAddressScheme"
              ariaLabel="Peppol ID scheme"
              placeholder={SCHEME_SELECT_OPTIONS[0].label}
              options={SCHEME_SELECT_OPTIONS}
              ariaDescribedBy={errors.electronicAddressScheme ? fieldErrorId("electronicAddressScheme") : undefined}
            />
            <Input id="electronicAddress" aria-label="Peppol ID" maxLength={80} {...register("electronicAddress")} {...fieldErrorProps("electronicAddress", errors.electronicAddress as never)} />
          </div>
          <FieldError name="electronicAddressScheme" message={messageOf(errors, "electronicAddressScheme")} />
          <FieldError name="electronicAddress" message={messageOf(errors, "electronicAddress")} />
        </FormRevealField>
      )}
    </>
  );
}

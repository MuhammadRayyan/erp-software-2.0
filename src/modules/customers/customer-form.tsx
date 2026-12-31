"use client";
import { FormError } from "@/components/form-error";

import { DocumentFormFooter } from "@/components/document-form-footer";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useWatch } from "react-hook-form";
import { useSaveForm } from "@/hooks/use-save-form";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { FormRevealField } from "@/components/ui/reveal-field";
import { FormSelect } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { CustomFieldInputs, type CustomFieldInputDefinition } from "@/modules/custom-fields/custom-field-inputs";
import { buildInitialCustomFieldValues, firstMissingRequiredCustomField, haveCustomFieldValuesChanged } from "@/modules/custom-fields/custom-field-display";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { saveAnswer } from "@/lib/action-result";
import { createCustomerAction, updateCustomerAction } from "./actions";
import { PartyAddressFields, PartyEInvoicingFields, PartyTaxFields, hasEInvoicingError } from "@/modules/shared/party-identity-fields";
import { useAskedField } from "@/hooks/use-asked-field";
import { CustomerNeeds } from "@/modules/einvoicing/ui/readiness-hints";
import { customerInputSchema, defaultDelivery, type CustomerInput } from "./customer-input";
import { PartyCurrencyField, type PartyCurrencies } from "@/modules/currency/party-currency-field";
import { PaymentTermField } from "@/modules/payment-terms/components/payment-term-field";
import type { PaymentTermRules } from "@/modules/payment-terms/terms";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps, applyServerFieldErrors, focusFirstInvalidField, refuseSave } from "@/lib/form-errors";

type Values = CustomerInput;

const PARTY_KIND_OPTIONS = [
  { value: "business", label: "Business" },
  { value: "government", label: "Government entity" },
  { value: "consumer", label: "Private person (no e-invoice)" },
];

export function CustomerForm({
  businessId,
  customerId,
  initial,
  paymentTerms,
  currencies,
  customFields = [],
  customFieldValues,
  eInvoicingActive = false,
  openEInvoicing = false,
}: {
  businessId: string;
  customerId?: string;
  /** The list of Settings and the default. */
  paymentTerms: PaymentTermRules;
  /** Those of the business, for the currency field. */
  currencies?: PartyCurrencies;
  /** Marks what e-invoices still need. */
  eInvoicingActive?: boolean;
  /** Open the e-invoicing section on load (the e-invoice tab's "Edit customer" link). */
  openEInvoicing?: boolean;
  initial?: Values;
  customFields?: CustomFieldInputDefinition[];
  customFieldValues?: Record<string, string>;
}) {
  const [serverError, setServerError] = useState("");
  const initialCustomValues = useMemo(
    () => buildInitialCustomFieldValues(customFields, customFieldValues),
    [customFields, customFieldValues],
  );
  const [customValues, setCustomValues] = useState<Record<string, string>>(initialCustomValues);
  const form = useSaveForm<Values>({
    resolver: zodResolver(customerInputSchema),
    // Validate on submit, then live as the user corrects fields. Blur validation
    // inserted error text that shifted the Save button mid-click.
    mode: "onSubmit",
    reValidateMode: "onChange",
    defaultValues: initial ?? {
      name: "",
      email: "",
      phone: "",
      trn: "",
      legalRegistrationIdentifier: "",
      legalRegistrationType: "",
      legalRegistrationAuthority: "",
      electronicAddress: "",
      electronicAddressScheme: "",
      tin: "",
      einvoiceDelivery: "network",
      addressLine1: "",
      addressLine2: "",
      city: "",
      countrySubdivision: "",
      postalCode: "",
      countryCode: "AE",
      buyerReference: "",
      einvoicePartyKind: "business",
      einvoiceSameTaxGroup: false,
      paymentTermsId: "",
      paymentTermsDays: 0,
      creditLimit: "",
      deliveryAddress: "",
      isActive: true,
    },
  }, {
    beside: { dirty: haveCustomFieldValuesChanged(initialCustomValues, customValues), values: customValues, restore: (values) => setCustomValues(values as Record<string, string>) },
  });
  const {
    register,
    handleSubmit,
    setError,
    control,
    setValue,
    getValues,
    formState: { errors, isSubmitting },
  } = form;

  // A new customer's e-invoice delivery follows the country and TRN until another one is chosen by hand.
  const [countryCode, trn] = useWatch({ control, name: ["countryCode", "trn"] });
  const suggestedDelivery = useRef<Values["einvoiceDelivery"]>("network");
  useEffect(() => {
    if (initial || getValues("einvoiceDelivery") !== suggestedDelivery.current) return;
    suggestedDelivery.current = defaultDelivery({ countryCode, trn });
    setValue("einvoiceDelivery", suggestedDelivery.current);
  }, [initial, countryCode, trn, getValues, setValue]);

  // The delivery address is free text; it is shown only when it differs from the
  // structured address (empty means "deliver to the address above").
  // The e-invoicing section is there while e-invoicing is on, collapsed; it opens itself when one of its
  // fields fails validation so the error is never hidden behind the fold.
  const [eInvoicingOpen, setEInvoicingOpen] = useState(openEInvoicing);
  useAskedField();
  const isPrivate = useCallback(() => setValue("einvoicePartyKind", "consumer", { shouldDirty: true }), [setValue]);

  const [ownDelivery, setOwnDelivery] = useState(false);
  const separateDelivery = Boolean(useWatch({ control, name: "deliveryAddress" })) || ownDelivery;


  async function submit(values: Values) {
    setServerError("");
    const missingCustomField = firstMissingRequiredCustomField(customFields, customValues);
    if (missingCustomField) return refuseSave(setError, setServerError, `"${missingCustomField}" is required.`);
    const result = await saveAnswer(customerId
      ? updateCustomerAction(businessId, customerId, values, customValues)
      : createCustomerAction(businessId, values, customValues));
    if (result.fieldErrors) {
      if (hasEInvoicingError(Object.keys(result.fieldErrors))) setEInvoicingOpen(true);
      applyServerFieldErrors(setError, result.fieldErrors);
    }
    if (result.error) setServerError(result.error);
  }

  const cancelHref = customerId ? `/b/${businessId}/customers/${customerId}` : `/b/${businessId}/customers`;

  return (
    <form
      onSubmit={handleSubmit(submit, (invalid, event) => {
        if (hasEInvoicingError(Object.keys(invalid))) setEInvoicingOpen(true);
        focusFirstInvalidField(invalid, event);
      })} className="space-y-7 max-w-4xl" noValidate>
      {/* A new customer is not held up by it: the invoice says what he lacks. */}
      <CustomerNeeds control={control} active={eInvoicingActive && Boolean(customerId)} onPrivate={isPrivate}>
      <UnfinishedBanner unfinished={form.unfinished} />
      {serverError && <FormError message={serverError} />}

      {/* Primary Section: Contact & Billing Information */}
      <section className="border-b border-border pb-7">
        <h2 className="text-base font-semibold">Primary details</h2>
        <div className="mt-5 grid gap-5 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="name" required>Customer name</Label>
            <Input id="name" {...register("name")} {...fieldErrorProps("name", errors.name)} />
            <FieldError name="name" message={errors.name?.message} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="email">Email</Label>
            <Input id="email" type="email" {...register("email")} {...fieldErrorProps("email", errors.email)} />
            <FieldError name="email" message={errors.email?.message} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="phone">Phone</Label>
            <Input id="phone" type="tel" {...register("phone")} {...fieldErrorProps("phone", errors.phone)} />
            <FieldError name="phone" message={errors.phone?.message} />
          </div>

          <PartyTaxFields form={form} />
        </div>
      </section>

      <section className="border-b border-border pb-7">
        <h2 className="text-base font-semibold">Address</h2>
        <div className="mt-5 space-y-5">
          <PartyAddressFields form={form} />
          <CheckboxField
            checked={!separateDelivery}
            onCheckedChange={(checked) => {
              setOwnDelivery(!checked);
              if (checked) form.setValue("deliveryAddress", "", { shouldDirty: true });
            }}
            label="Deliver to the address above"
          />
          {separateDelivery && (
            <div className="space-y-1.5 erp-reveal">
              <Label htmlFor="deliveryAddress">Delivery address</Label>
              <Textarea
                id="deliveryAddress"
                rows={3}
                {...register("deliveryAddress")}
                {...fieldErrorProps("deliveryAddress", errors.deliveryAddress)}
              />
              <FieldError name="deliveryAddress" message={errors.deliveryAddress?.message} />
            </div>
          )}
        </div>
      </section>

      {/* Additional Options Section */}
      <section className="border-b border-border pb-7">
        <h2 className="text-base font-semibold">Additional options</h2>
        <div className="mt-5 grid gap-5 sm:grid-cols-2">
          <PaymentTermField control={control} setValue={form.setValue} rules={paymentTerms} initialDays={initial?.paymentTermsId ? 0 : Number(initial?.paymentTermsDays ?? 0)} />
          <PartyCurrencyField control={control} setValue={form.setValue} currencies={currencies} />
          <FormRevealField
            control={form.control}
            setValue={form.setValue}
            names={["creditLimit"]}
            label="Credit limit"
            className="sm:col-span-2"
            contentClassName={FIELD_WIDTH.sm}
          >
            <Input
              id="creditLimit"
              aria-label="Credit limit"
              type="number"
              {...register("creditLimit")}
              {...fieldErrorProps("creditLimit", errors.creditLimit)}
            />
            <FieldError name="creditLimit" message={errors.creditLimit?.message} />
          </FormRevealField>

          <div className="space-y-1.5 sm:col-span-2 pt-2">
            <Controller
              control={control}
              name="isActive"
              render={({ field }) => (
                <CheckboxField
                  checked={Boolean(field.value)}
                  onCheckedChange={(checked) => field.onChange(Boolean(checked))}
                  label="Active customer"
                />
              )}
            />
          </div>
        </div>
      </section>

      {(eInvoicingActive || eInvoicingOpen) && <details
        open={eInvoicingOpen}
        onToggle={(event) => setEInvoicingOpen(event.currentTarget.open)}
        className="group border-b border-border pb-7"
      >
        <summary className="cursor-pointer text-base font-semibold text-foreground select-none">
          E-invoicing
        </summary>
        <div className="mt-5 space-y-5">
          <div className="grid gap-5 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="einvoicePartyKind">Customer type</Label>
              <FormSelect control={control} name="einvoicePartyKind" id="einvoicePartyKind" ariaLabel="Customer type" options={PARTY_KIND_OPTIONS} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="buyerReference">Buyer reference</Label>
              <Input id="buyerReference" {...register("buyerReference")} {...fieldErrorProps("buyerReference", errors.buyerReference)} />
              <FieldError name="buyerReference" message={errors.buyerReference?.message} />
            </div>
          </div>
          <PartyEInvoicingFields form={form} party="customer" />
          <Controller
            control={control}
            name="einvoiceSameTaxGroup"
            render={({ field }) => (
              <CheckboxField
                checked={Boolean(field.value)}
                onCheckedChange={(checked) => field.onChange(Boolean(checked))}
                label="Same tax group (no e-invoice)"
              />
            )}
          />
        </div>
      </details>}

      {/* Custom Fields Section */}
      {customFields.length > 0 && (
        <section className="border-b border-border pb-7">
          <h2 className="text-base font-semibold">Custom fields</h2>
          <CustomFieldInputs
            definitions={customFields}
            values={customValues}
            onChange={(definitionId, value) => setCustomValues((current) => ({ ...current, [definitionId]: value }))}
            className="mt-5 grid gap-5 sm:grid-cols-2"
            checkboxClassName="size-4 rounded-[4px] border-border-strong accent-primary"
          />
        </section>
      )}

      <DocumentFormFooter cancelHref={cancelHref}>
        <Button permission={"save"} type="submit" loading={isSubmitting}>
          {customerId ? "Save changes" : "Save customer"}
        </Button>
      </DocumentFormFooter>
      </CustomerNeeds>
    </form>
  );
}

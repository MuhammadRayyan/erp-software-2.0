"use client";

import { partyOptions } from "@/components/documents/party-options";
import { saveAnswer } from "@/lib/action-result";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useFieldArray, useWatch, type Control, type FieldErrors, type UseFormGetValues, type UseFormRegister, type UseFormSetValue } from "react-hook-form";
import { useSaveForm } from "@/hooks/use-save-form";
import type { z } from "zod";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { FormRevealField } from "@/components/ui/reveal-field";
import { FieldError } from "@/components/ui/field-error";
import { DocumentFormFooter, DocumentSaveButton } from "@/components/document-form-footer";
import {
  DocumentLineTable,
  DocumentPricingOptions,
  DocumentWorkspaceLayout,
  IsolatedDocumentTotals,
  LineColumnsMenu,
  useDocumentColumnVisibility,
} from "@/components/documents";
import { DraftRecoveryBanner } from "@/components/documents/draft-recovery-banner";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { useDocumentFormExtras } from "@/modules/documents/use-document-form-extras";
import type { DocumentFormExtras } from "@/modules/documents/document-extras-input";
import { useFormDraftRecovery } from "@/hooks/use-form-draft-recovery";
import { applyServerFieldErrors, fieldErrorId, fieldErrorProps, focusFirstInvalidField, refuseSave } from "@/lib/form-errors";
import { documentDiscountError, newLineTaxCodeId } from "@/components/documents/document-calculations";
import type { ActionResult } from "@/lib/action-result";
import { useItemPricesInCurrency } from "@/modules/currency/use-item-prices-in-currency";
import { itemPriceInput } from "@/modules/currency/conversion";
import { DocumentCurrencyFields, type DocumentCurrencyOption, type DocumentRateOption } from "@/modules/currency/document-currency-fields";
import { useDefaultTaxCode } from "@/modules/tax/use-default-tax-code";
import type { TaxDefaults } from "@/modules/tax/default-tax-code";
import type { CustomFieldInputDefinition } from "@/modules/custom-fields/custom-field-inputs";
import { sectionFormError, sectionServerError, useDocumentSectionSlots } from "@/modules/document-sections/components/document-section-slots";
import type { TermsSectionOption } from "@/modules/document-sections/terms-options";

/**
 * What differs between the sales/purchase quote and order forms. Everything
 * else — header fields, line table, pricing options, totals, sections, draft
 * recovery and saving — is shared.
 */
export type TradeDocumentFormConfig = {
  /** Draft-recovery key and the list path, e.g. "sales-quote" + "/sales/quotes". */
  kind: "sales-quote" | "purchase-quote" | "sales-order" | "purchase-order" | "sales-proforma" | "purchase-proforma";
  basePath: string;
  /** Sales documents have a customer and sales prices; purchases a supplier and purchase prices. */
  direction: "sales" | "purchases";
  headerTitle: string;
  dateLabel: string;
  expectedDateLabel: string;
  /** Form field of that second date; purchase quotes call it `expiryDate`. */
  expectedDateField?: "expectedDate" | "expiryDate";
  /** Orders: the expected date is optional and sits behind a tick box (quotes keep "Valid until" visible). */
  expectedDateOptional?: boolean;
  /** The status in which the document is issued (currency is locked, save keeps it issued). */
  issuedStatus: string;
  /** Other statuses that count as issued when editing (sales orders: completed). */
  alsoIssuedStatuses?: readonly string[];
  /** Sales documents carry a one-line subject. */
  showSubject?: boolean;
  /** Orders can link the quote they came from. */
  sourceQuoteField?: "salesQuoteId" | "purchaseQuoteId";
  sourceQuoteLabel?: string;
  /** Label of the reference field ("Reference" unless set: the customer's own number on sales documents). */
  referenceLabel?: string;
};

export type TradeDocumentParty = { id: string; name: string; isActive?: boolean; defaultCurrencyCode: string | null; countryCode?: string | null; trn?: string | null };
export type TradeDocumentTaxCode = { id: string; name: string; rateBasisPoints: number; vatCategory?: string | null };
export type TradeDocumentProject = { id: string; code: string; name: string; customerId?: string | null; customerIds?: string[] };
export type TradeDocumentItem = {
  id: string;
  sku: string | null;
  name: string;
  salesPriceMinor?: number | null;
  purchasePriceMinor?: number | null;
};
/** A quote an order can be linked to; `partyId` is its customer or supplier. */
export type TradeDocumentSourceQuote = { id: string; quoteNumber: string; date?: string; partyId: string };

export type TradeDocumentSaveIntent = "draft" | "issue";

/** What a document's own fields get to render with (pro formas: their links and the amount asked for). */
export type TradeDocumentFormSlot = {
  control: Control<any>;
  register: UseFormRegister<any>;
  setValue: UseFormSetValue<any>;
  getValues: UseFormGetValues<any>;
  errors: FieldErrors<any>;
  partyId: string | undefined;
  taxCodes: TradeDocumentTaxCode[];
  currencyCode: string;
  minorUnit: number;
};

export function TradeDocumentForm({
  config,
  schema,
  businessId,
  documentId,
  isPrefilled = false,
  status = "draft",
  parties,
  taxCodes,
  taxDefaults,
  projects,
  items,
  sourceQuotes,
  currency,
  currencies,
  rates,
  initial,
  lineCustomFields = [],
  termsOptions = [],
  formExtras,
  onSave,
  slots,
}: {
  config: TradeDocumentFormConfig;
  schema: z.ZodType<any, any, any>;
  businessId: string;
  documentId?: string;
  isPrefilled?: boolean;
  status?: string;
  parties: TradeDocumentParty[];
  taxCodes: TradeDocumentTaxCode[];
  /** New documents only: the default tax follows the date and the supplier. */
  taxDefaults?: TaxDefaults;
  projects: TradeDocumentProject[];
  items: TradeDocumentItem[];
  sourceQuotes?: TradeDocumentSourceQuote[];
  currency: string;
  currencies: DocumentCurrencyOption[];
  rates: DocumentRateOption[];
  initial: any;
  lineCustomFields?: CustomFieldInputDefinition[];
  termsOptions?: TermsSectionOption[];
  /** PDF template choices and header custom fields (getDocumentFormExtras). */
  formExtras?: DocumentFormExtras;
  /** Saves and, on success, redirects (the server action does). */
  onSave: (values: any, intent: TradeDocumentSaveIntent) => Promise<ActionResult | { error?: string; fieldErrors?: Record<string, string[]> }>;
  /**
   * The document's own fields: in the header (after the party),
   * in the pricing options box under the line items (after "Discount on total"),
   * and under the totals.
   */
  slots?: {
    afterParty?: (slot: TradeDocumentFormSlot) => ReactNode;
    pricing?: (slot: TradeDocumentFormSlot) => ReactNode;
    afterTotals?: (slot: TradeDocumentFormSlot) => ReactNode;
  };
}) {
  const router = useRouter();
  const isSales = config.direction === "sales";
  const partyField = isSales ? "customerId" : "supplierId";
  const partyLabel = isSales ? "Customer" : "Supplier";
  const partyNoun = isSales ? "customer" : "supplier";
  const issued = status === config.issuedStatus || Boolean(status && config.alsoIssuedStatuses?.includes(status));

  const [serverError, setServerError] = useState("");
  const [partyList, setPartyList] = useState(parties);
  const [projectList, setProjectList] = useState(projects);
  const [itemList, setItemList] = useState(items);
  useEffect(() => { setPartyList(parties); }, [parties]);
  useEffect(() => { setProjectList(projects); }, [projects]);
  useEffect(() => { setItemList(items); }, [items]);

  // The code last chosen in "Default tax": a new line takes it only when no line has a code.
  const [globalTaxCodeId, setGlobalTaxCodeId] = useState<string>(
    () => initial.lines[0]?.taxCodeId || "",
  );
  const form = useSaveForm<any>({
    resolver: zodResolver(schema),
    // Validate on submit, then live as the user corrects fields. Blur validation
    // inserted error text that shifted the Save button mid-click.
    mode: "onSubmit",
    reValidateMode: "onChange",
    defaultValues: initial,
  });
  const { register, control, handleSubmit, reset, watch, setError, setValue, getValues, formState: { errors, isSubmitting, isDirty, isSubmitSuccessful } } = form;
  const extras = useDocumentFormExtras(formExtras);
  const keepsDraft = !documentId && !isPrefilled;
  useUnsavedChanges((isDirty || extras.dirty) && !isSubmitSuccessful, { draftKept: keepsDraft });
  const draftRecovery = useFormDraftRecovery({
    storageKey: `erp-draft:${businessId}:${config.kind}:new`,
    enabled: keepsDraft,
    watch,
    reset,
    isDirty,
    isSubmitSuccessful,
  });
  const { fields, append, remove, insert, move } = useFieldArray({ control, name: "lines" });
  const sectionSlots = useDocumentSectionSlots({ control, setValue, getValues, termsOptions });
  const colVis = useDocumentColumnVisibility({ lineTaxCodes: false, lines: initial.lines });

  const currencyCode = useWatch({ control, name: "currencyCode" }) || currency;
  const exchangeRateToBase = useWatch({ control, name: "exchangeRateToBase" }) || "";
  const exchangeRateDate = useWatch({ control, name: "exchangeRateDate" }) || "";
  const exchangeRateSource = useWatch({ control, name: "exchangeRateSource" }) || "";
  const documentDate = useWatch({ control, name: "date" }) || "";
  const partyId: string | undefined = useWatch({ control, name: partyField });
  const minorUnit = currencies.find((entry) => entry.code === currencyCode)?.minorUnit ?? 2;
  const baseMinorUnit = currencies.find((entry) => entry.code === currency)?.minorUnit ?? 2;

  // Sales projects can be tied to customers; purchase documents list them all.
  const availableProjects = useMemo(
    () =>
      !isSales || !partyId
        ? projectList
        : projectList.filter((project) => {
            if (project.customerIds && project.customerIds.length > 0) return project.customerIds.includes(partyId);
            return !project.customerId || project.customerId === partyId;
          }),
    [isSales, projectList, partyId],
  );
  const availableQuotes = useMemo(
    () => (sourceQuotes ?? []).filter((quote) => !partyId || quote.partyId === partyId),
    [sourceQuotes, partyId],
  );

  const partyChoices = useMemo(() => partyOptions(partyList), [partyList]);
  const quoteOptions = useMemo<ComboboxOption[]>(
    () => availableQuotes.map((quote) => ({ value: quote.id, label: quote.quoteNumber, description: quote.date })),
    [availableQuotes],
  );
  const projectOptions = useMemo<ComboboxOption[]>(
    () => availableProjects.map((project) => ({ value: project.id, label: `${project.code} — ${project.name}`, keywords: [project.code, project.name] })),
    [availableProjects],
  );
  const taxOptions = useMemo<ComboboxOption[]>(() => taxCodes.map((taxCode) => ({ value: taxCode.id, label: taxCode.name })), [taxCodes]);

  function duplicateLine(index: number) {
    insert(index + 1, { ...getValues(`lines.${index}`) });
  }
  function updateGlobalTax(newTaxId: string) {
    if (!newTaxId) return;
    setGlobalTaxCodeId(newTaxId);
    const currentLines: unknown[] = getValues("lines") ?? [];
    currentLines.forEach((_, i) => setValue(`lines.${i}.taxCodeId`, newTaxId, { shouldDirty: true, shouldTouch: true }));
  }
  useDefaultTaxCode({
    defaults: taxDefaults,
    date: documentDate,
    party: partyList.find((party) => party.id === partyId),
    lineCodes: () => (getValues("lines") ?? []).map((line: { taxCodeId?: string }) => line.taxCodeId ?? ""),
    apply: updateGlobalTax,
  });
  const itemPriceOf = (item: TradeDocumentItem | undefined) => (isSales ? item?.salesPriceMinor : item?.purchasePriceMinor);
  const itemRate = currencyCode === currency ? "1" : exchangeRateToBase;
  useItemPricesInCurrency({
    minorUnit,
    rateToBase: itemRate,
    lines: () => (getValues("lines") ?? []).map((line: { itemId?: string; unitPrice: string }) => ({ itemPriceMinor: itemPriceOf(itemList.find((item) => item.id === line.itemId)), unitPrice: line.unitPrice })),
    setPrice: (index, unitPrice) => setValue(`lines.${index}.unitPrice`, unitPrice, { shouldDirty: true }),
  });
  function selectItem(index: number, itemId: string, sourceItems = itemList) {
    const item = sourceItems.find((entry) => entry.id === itemId);
    if (!item) return;
    setValue(`lines.${index}.description`, item.name, { shouldDirty: true, shouldTouch: true });
    const priceMinor = itemPriceOf(item);
    if (priceMinor != null) {
      setValue(`lines.${index}.unitPrice`, itemPriceInput(priceMinor, minorUnit, itemRate), { shouldDirty: true, shouldTouch: true });
    }
  }

  async function save(values: any, intent: TradeDocumentSaveIntent) {
    setServerError("");
    if (sectionSlots.busy) return refuseSave(setError, setServerError, sectionSlots.busy);
    const missing = extras.missingRequired();
    if (missing) return refuseSave(setError, setServerError, `"${missing}" is required.`);
    const discountError = documentDiscountError(values, minorUnit);
    if (discountError) {
      setError("documentDiscountValue", { message: discountError }, { shouldFocus: true });
      return;
    }
    draftRecovery.clearDraft();
    const result = await saveAnswer(onSave({ ...values, ...extras.payload() }, intent));
    if (result.fieldErrors || result.error) draftRecovery.preserveDraft(values);
    if (result.fieldErrors) {
      applyServerFieldErrors(setError, result.fieldErrors);
      const sectionError = sectionServerError(result.fieldErrors);
      if (sectionError && !result.error) setServerError(sectionError);
    }
    if (result.error) {
      setError("root.serverError", { message: result.error });
      setServerError(result.error);
    }
    if (!result.error && !result.fieldErrors) broadcastLiveRefresh();
  }

  // Section fields have no inline error slot: say what is wrong above the form.
  function onInvalid(formErrors: Parameters<typeof focusFirstInvalidField>[0]) {
    const sectionError = sectionFormError(formErrors as Record<string, unknown>);
    if (sectionError) setServerError(sectionError);
    focusFirstInvalidField(formErrors);
  }

  const listHref = `/b/${businessId}${config.basePath}`;
  const cancelHref = documentId ? `${listHref}/${documentId}` : listHref;
  const errorMessage = (name: string) => (errors[name]?.message as string | undefined) ?? undefined;
  const slot: TradeDocumentFormSlot = { control, register, setValue, getValues, errors, partyId, taxCodes, currencyCode, minorUnit };
  const quoteField = config.sourceQuoteField;
  const expectedDateField = config.expectedDateField ?? "expectedDate";

  return (
    <DocumentWorkspaceLayout
      banner={
        <DraftRecoveryBanner
          hasDraft={draftRecovery.hasDraft}
          savedAt={draftRecovery.savedAt}
          onRestore={draftRecovery.restoreDraft}
          onDiscard={draftRecovery.discardDraft}
        />
      }
      serverError={serverError}
      headerTitle={config.headerTitle}
      header={
        <div className="grid gap-4 md:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor={partyField} required>{partyLabel}</Label>
            <Controller
              control={control}
              name={partyField}
              render={({ field }) => (
                <Combobox
                  ref={field.ref}
                  id={partyField}
                  ariaLabel={partyLabel}
                  ariaInvalid={!!errors[partyField]}
                  ariaDescribedBy={errors[partyField] ? fieldErrorId(partyField) : undefined}
                  options={partyChoices}
                  value={field.value ?? ""}
                  onValueChange={(next) => {
                    field.onChange(next);
                    // A draft follows the party's currency.
                    if (status === "draft" && next) {
                      const code = partyList.find((party) => party.id === next)?.defaultCurrencyCode ?? currency;
                      setValue("currencyCode", code);
                      setValue("exchangeRateToBase", code === currency ? "1" : "");
                      setValue("exchangeRateDate", code === currency ? documentDate : "");
                      setValue("exchangeRateSource", code === currency ? "Base" : "");
                    }
                  }}
                  placeholder={`Choose a ${partyNoun}…`}
                  searchPlaceholder={`Search ${partyNoun}…`}
                />
              )}
            />
            <FieldError name={partyField} message={errorMessage(partyField)} />
          </div>

          {slots?.afterParty?.(slot)}

          {quoteField && (
            <div className="space-y-1.5">
              <Label htmlFor={quoteField}>{config.sourceQuoteLabel}</Label>
              <Controller
                control={control}
                name={quoteField}
                render={({ field }) => (
                  <Combobox
                    ref={field.ref}
                    id={quoteField}
                    ariaLabel={config.sourceQuoteLabel ?? "Quote"}
                    options={quoteOptions}
                    value={field.value ?? ""}
                    onValueChange={(next) => {
                      field.onChange(next);
                      const quote = sourceQuotes?.find((entry) => entry.id === next);
                      if (quote) {
                        if (!getValues(partyField)) setValue(partyField, quote.partyId);
                        // A purchase order's reference may carry the quote number; a sales order's is the customer's PO.
                        if (config.direction === "purchases" && !getValues("reference")) setValue("reference", `Quote ${quote.quoteNumber}`);
                      }
                    }}
                    allowClear
                    clearLabel="No linked quote"
                    placeholder="No linked quote"
                    searchPlaceholder="Search quote…"
                  />
                )}
              />
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="date" required>{config.dateLabel}</Label>
            <Input id="date" type="date" {...register("date")} {...fieldErrorProps("date", errors.date as { message?: string } | undefined)} />
            <FieldError name="date" message={errorMessage("date")} />
          </div>

          {config.expectedDateOptional ? null : (
            <div className="space-y-1.5">
              <Label htmlFor={expectedDateField}>{config.expectedDateLabel}</Label>
              <Input id={expectedDateField} type="date" {...register(expectedDateField)} />
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="projectId">Project</Label>
            <Controller
              control={control}
              name="projectId"
              render={({ field }) => (
                <Combobox
                  ref={field.ref}
                  id="projectId"
                  ariaLabel="Project"
                  options={projectOptions}
                  value={field.value ?? ""}
                  onValueChange={field.onChange}
                  allowClear
                  clearLabel="No project"
                  placeholder="No project"
                  searchPlaceholder="Search project…"
                />
              )}
            />
          </div>

          <div className={quoteField ? "space-y-1.5" : "space-y-1.5 md:col-span-2"}>
            <Label htmlFor="reference">{config.referenceLabel ?? "Reference"}</Label>
            <Input id="reference" {...register("reference")} />
          </div>

          {config.expectedDateOptional && (
            <FormRevealField control={control} setValue={setValue} names={["expectedDate"]} label={config.expectedDateLabel} className="md:col-span-3" contentClassName={FIELD_WIDTH.sm}>
              <Input id="expectedDate" aria-label={config.expectedDateLabel} type="date" {...register("expectedDate")} />
            </FormRevealField>
          )}
          {config.showSubject && (
            <FormRevealField control={control} setValue={setValue} names={["subject"]} label="Subject" className="md:col-span-3" contentClassName={FIELD_WIDTH.lg}>
              <Input id="subject" aria-label="Subject" {...register("subject")} {...fieldErrorProps("subject", errors.subject as { message?: string } | undefined)} />
              <FieldError name="subject" message={errorMessage("subject")} />
            </FormRevealField>
          )}

          {extras.headerFields}
        </div>
      }
      beforeLines={sectionSlots.beforeLines}
      afterLines={sectionSlots.afterLines}
      linesTitle="Line items"
      linesActions={<LineColumnsMenu {...colVis.togglesProps} />}
      lines={
        <DocumentLineTable
          direction={config.direction}
          register={register}
          control={control}
          setValue={setValue}
          errors={errors}
          fields={fields}
          onAppend={(custom) =>
            append({
              itemId: "",
              description: "",
              quantity: "1",
              unitPrice: "0.00",
              discountType: "none",
              discountValue: "0",
              // The last line's code: what "Default tax" shows when the lines agree.
              taxCodeId: newLineTaxCodeId(getValues("lines"), globalTaxCodeId),
              projectId: "",
              customFields: {},
              ...custom,
            })
          }
          onRemove={remove}
          onDuplicate={duplicateLine}
          onMove={move}
          items={itemList}
          onItemSelect={selectItem}
          accountAriaLabel={isSales ? "sales account" : "expense account"}
          taxCodes={taxCodes}
          projects={availableProjects}
          lineCustomFields={lineCustomFields}
          currencyCode={currencyCode}
          minorUnit={minorUnit}
          itemRate={itemRate}
          {...colVis.tableProps}
        />
      }
      bottomLeft={
        <DocumentPricingOptions
          control={control}
          defaultTax={{ options: taxOptions, value: globalTaxCodeId, onChange: updateGlobalTax }}
          showAmountsIncludeTaxToggle
          showDocumentDiscount
          extra={slots?.pricing?.(slot)}
          currency={
            <DocumentCurrencyFields
              compact
              baseCurrencyCode={currency}
              currencies={currencies}
              rates={rates}
              currencyCode={currencyCode}
              exchangeRateToBase={exchangeRateToBase}
              exchangeRateDate={exchangeRateDate}
              exchangeRateSource={exchangeRateSource}
              relevantDate={documentDate}
              disabled={issued}
              onChange={(field, value) => setValue(field, value)}
            />
          }
        />
      }
      bottomRight={
        <>
          <IsolatedDocumentTotals
            control={control}
            taxCodes={taxCodes}
            currencyCode={currencyCode}
            minorUnit={minorUnit}
            baseCurrencyCode={currency}
            baseMinorUnit={baseMinorUnit}
            exchangeRateToBase={exchangeRateToBase}
          />
          {slots?.afterTotals?.(slot)}
        </>
      }
      afterBottom={sectionSlots.termsEditor}
      footer={
        <DocumentFormFooter onCancel={() => router.push(cancelHref)} status={status}>
          <DocumentSaveButton
            issued={issued}
            issuedPermission="approve"
            isSubmitting={isSubmitting}
            onSaveDraft={handleSubmit((values) => save(values, "draft"), onInvalid)}
            onSaveChanges={handleSubmit((values) => save(values, "issue"), onInvalid)}
          />
        </DocumentFormFooter>
      }
    />
  );
}

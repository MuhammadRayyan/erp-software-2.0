"use client";

import { startCurrency } from "@/modules/currency/rates";
import { CreditLimitNote } from "@/modules/customers/credit-limit-note";
import { NoneYet } from "@/components/none-yet";
import { partyOptions } from "@/components/documents/party-options";
import { saveAnswer } from "@/lib/action-result";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useFieldArray, useWatch, type Control, type FieldErrors, type UseFormGetValues, type UseFormRegister, type UseFormSetValue } from "react-hook-form";
import { useSaveForm } from "@/hooks/use-save-form";
import { useFillFrom } from "@/hooks/use-fill-from";
import type { z } from "zod";
import { ALREADY_MADE, AlreadyMade, type NamedDocument } from "@/components/documents/already-made";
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
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { useDocumentFormExtras } from "@/modules/documents/use-document-form-extras";
import type { DocumentFormExtras } from "@/modules/documents/document-extras-input";
import { applyServerFieldErrors, fieldErrorId, fieldErrorProps, focusFirstInvalidField, refuseSave } from "@/lib/form-errors";
import { documentDiscountError, newLineTaxCodeId } from "@/components/documents/document-calculations";
import type { ActionResult } from "@/lib/action-result";
import { useItemPricesInCurrency } from "@/modules/currency/use-item-prices-in-currency";
import { projectOptions, projectsForCustomer } from "@/modules/projects/project-options";
import { itemLineText } from "@/modules/inventory/item-line-text";
import { itemPriceInput } from "@/modules/currency/conversion";
import { DocumentCurrencyFields, type DocumentCurrencyFieldsHandle, type DocumentCurrencyOption, type DocumentRateOption } from "@/modules/currency/document-currency-fields";
import { useDefaultTaxCode } from "@/modules/tax/use-default-tax-code";
import type { TaxDefaults } from "@/modules/tax/default-tax-code";
import type { CustomFieldInputDefinition } from "@/modules/custom-fields/custom-field-inputs";
import { sectionFormError, sectionServerError, useDocumentSectionSlots } from "@/modules/document-sections/components/document-section-slots";
import type { TermsSectionOption } from "@/modules/document-sections/terms-options";
import type { TradeDocumentState } from "@/modules/documents/engine/trade-document-engine";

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

export type TradeDocumentParty = { id: string; name: string; isActive?: boolean; defaultCurrencyCode: string | null; countryCode?: string | null; trn?: string | null; /** Customers of quotes and orders. */ creditLimitMinor?: number | null };
export type TradeDocumentTaxCode = { id: string; name: string; rateBasisPoints: number; vatCategory?: string | null };
export type TradeDocumentProject = { id: string; code: string; name: string; customerId?: string | null; customerIds?: string[]; customerName?: string | null };
export type TradeDocumentItem = {
  id: string;
  sku: string | null;
  name: string;
  description?: string | null;
  salesPriceMinor?: number | null;
  purchasePriceMinor?: number | null;
};
/** A quote an order can be linked to; `partyId` is its customer or supplier. */
export type TradeDocumentSourceQuote = { id: string; quoteNumber: string; date?: string; partyId: string } & QuoteUse;

/** What is already made from a quote: its orders, and what it invoiced, asked for or delivered without one. */
export type QuoteUse = { orders?: (NamedDocument & { id: string })[]; withoutOrder?: (NamedDocument & { /** The quote's only order takes it along when it is issued. */ goesAlong: boolean })[] };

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
  /** A chosen order or quote fills in a new form without typed lines (`useFillFrom`). */
  fillFrom: ReturnType<typeof useFillFrom>;
};

export type RevisionState = Pick<TradeDocumentState, "revisable" | "revisionWaiting">;

/** Why the currency of an issued one is greyed, and what does help: a revision only while one can be made. */
function otherCurrency(kind: TradeDocumentFormConfig["kind"], state?: RevisionState) {
  if (state?.revisable) return "Another currency needs a new revision.";
  if (state?.revisionWaiting) return "Another currency is chosen in the draft revision.";
  return `An issued ${kind.endsWith("proforma") ? "pro forma" : kind.endsWith("quote") ? "quote" : "order"} keeps its currency. Duplicate it for another.`;
}

export function TradeDocumentForm({
  config,
  schema,
  businessId,
  documentId,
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
  wordsOnly = false,
  state,
  onSave,
  slots,
  withoutPrices = false,
}: {
  config: TradeDocumentFormConfig;
  schema: z.ZodType<any, any, any>;
  businessId: string;
  documentId?: string;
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
  /** An accepted quote: only its reference, validity and wording. */
  wordsOnly?: boolean;
  /** Of an issued quote or order: where another currency can be chosen. */
  state?: RevisionState;
  /** Saves and, on success, redirects (the server action does). `ordersKnown`: the orders its quote had when this one was started; one made since is said first (`orders`). */
  onSave: (values: any, intent: TradeDocumentSaveIntent, ordersKnown?: string[]) => Promise<ActionResult | { error?: string; fieldErrors?: Record<string, string[]>; orders?: (NamedDocument & { id: string })[] }>;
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
  /** A request for prices: nothing on the form speaks of money. */
  withoutPrices?: boolean;
}) {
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
  const extras = useDocumentFormExtras(formExtras);
  const form = useSaveForm<any>({
    resolver: zodResolver(schema),
    // Validate on submit, then live as the user corrects fields. Blur validation
    // inserted error text that shifted the Save button mid-click.
    mode: "onSubmit",
    reValidateMode: "onChange",
    defaultValues: initial,
  }, { beside: extras.beside });
  const { register, control, handleSubmit, setError, setValue, getValues, formState: { errors, isSubmitting } } = form;
  const { fields, append, remove, insert, move } = useFieldArray({ control, name: "lines" });
  const fillFrom = useFillFrom(form, initial, !documentId);
  const sectionSlots = useDocumentSectionSlots({ control, setValue, getValues, termsOptions });
  const colVis = useDocumentColumnVisibility({ lineTaxCodes: false, lines: initial.lines });

  const currencyCode = useWatch({ control, name: "currencyCode" }) || currency;
  const exchangeRateToBase = useWatch({ control, name: "exchangeRateToBase" }) || "";
  const exchangeRateDate = useWatch({ control, name: "exchangeRateDate" }) || "";
  const exchangeRateSource = useWatch({ control, name: "exchangeRateSource" }) || "";
  const currencyFields = useRef<DocumentCurrencyFieldsHandle>(null);
  const documentDate = useWatch({ control, name: "date" }) || "";
  const partyId: string | undefined = useWatch({ control, name: partyField });
  const minorUnit = currencies.find((entry) => entry.code === currencyCode)?.minorUnit ?? 2;
  const baseMinorUnit = currencies.find((entry) => entry.code === currency)?.minorUnit ?? 2;

  const availableProjects = useMemo(() => projectsForCustomer(projectList, isSales ? partyId : null), [isSales, projectList, partyId]);
  const availableQuotes = useMemo(
    () => (sourceQuotes ?? []).filter((quote) => !partyId || quote.partyId === partyId),
    [sourceQuotes, partyId],
  );

  const partyChoices = useMemo(() => partyOptions(partyList), [partyList]);
  const quoteId: string = useWatch({ control, name: config.sourceQuoteField ?? "salesQuoteId" }) || "";
  // Orders of the quote that another tab, or somebody else, made since this form was opened.
  const [ordersSince, setOrdersSince] = useState<{ quoteId: string; orders: (NamedDocument & { id: string })[] } | null>(null);
  const linkedQuote = config.sourceQuoteField ? sourceQuotes?.find((quote) => quote.id === quoteId) : undefined;
  const quoteOrders = (ordersSince?.quoteId === quoteId ? ordersSince.orders : linkedQuote?.orders) ?? [];
  const quoteOptions = useMemo<ComboboxOption[]>(
    () => availableQuotes.map((quote) => ({ value: quote.id, label: quote.quoteNumber, description: quote.date })),
    [availableQuotes],
  );
  const projectChoices = useMemo(() => projectOptions(availableProjects), [availableProjects]);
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
    putBackCount: form.unfinished.putBackCount,
    defaults: taxDefaults,
    date: documentDate,
    party: partyList.find((party) => party.id === partyId),
    lineCodes: () => (getValues("lines") ?? []).map((line: { taxCodeId?: string }) => line.taxCodeId ?? ""),
    apply: updateGlobalTax,
  });
  const itemPriceOf = (item: TradeDocumentItem | undefined) => (isSales ? item?.salesPriceMinor : item?.purchasePriceMinor);
  const itemRate = currencyCode === currency ? "1" : exchangeRateToBase;
  useItemPricesInCurrency({
    putBackCount: form.unfinished.putBackCount,
    minorUnit,
    rateToBase: itemRate,
    lines: () => (getValues("lines") ?? []).map((line: { itemId?: string; unitPrice: string }) => ({ itemPriceMinor: itemPriceOf(itemList.find((item) => item.id === line.itemId)), unitPrice: line.unitPrice })),
    setPrice: (index, unitPrice) => setValue(`lines.${index}.unitPrice`, unitPrice, { shouldDirty: true }),
  });
  function selectItem(index: number, itemId: string, sourceItems = itemList) {
    const item = sourceItems.find((entry) => entry.id === itemId);
    if (!item) return;
    setValue(`lines.${index}.description`, itemLineText(item), { shouldDirty: true, shouldTouch: true });
    const priceMinor = itemPriceOf(item);
    if (priceMinor != null) {
      setValue(`lines.${index}.unitPrice`, itemPriceInput(priceMinor, minorUnit, itemRate), { shouldDirty: true, shouldTouch: true });
    }
  }

  async function save(values: any, intent: TradeDocumentSaveIntent) {
    setServerError("");
    if (sectionSlots.busy) return refuseSave(setError, setServerError, sectionSlots.busy);
    const missing = wordsOnly ? null : extras.missingRequired();
    if (missing) return refuseSave(setError, setServerError, `"${missing}" is required.`);
    const discountError = documentDiscountError(values, minorUnit);
    if (discountError) {
      setError("documentDiscountValue", { message: discountError }, { shouldFocus: true });
      return;
    }
    if (await currencyFields.current?.confirmRate() === false) return;
    const result = await saveAnswer(onSave({ ...values, ...extras.payload() }, intent, documentId || !linkedQuote ? undefined : quoteOrders.map((order) => order.id)));
    if ("orders" in result && result.orders) {
      setOrdersSince({ quoteId, orders: result.orders });
      setServerError(`${result.error} Save again to make another one.`);
      return;
    }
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
  const slot: TradeDocumentFormSlot = { control, register, setValue, getValues, errors, partyId, taxCodes, currencyCode, minorUnit, fillFrom };
  const quoteField = config.sourceQuoteField;
  const expectedDateField = config.expectedDateField ?? "expectedDate";

  return (
    <DocumentWorkspaceLayout
      banner={<UnfinishedBanner unfinished={form.unfinished} />}
      serverError={serverError}
      headerTitle={config.headerTitle}
      header={
        <div className="grid gap-4 md:grid-cols-3">
          {!wordsOnly && <><div className="space-y-1.5">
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
                  options={partyChoices} noneYet={<NoneYet kind={isSales ? "customer" : "supplier"} />}
                  value={field.value ?? ""}
                  onValueChange={(next) => {
                    field.onChange(next);
                    // A draft follows the party's currency.
                    if (status === "draft" && next) {
                      const code = startCurrency(currencies, partyList.find((party) => party.id === next)?.defaultCurrencyCode, currency);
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
            {isSales && <CreditLimitNote businessId={businessId} customer={partyList.find((party) => party.id === partyId)} currency={currency} />}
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
                        if (documentId && config.direction === "purchases" && !getValues("reference")) setValue("reference", `Quote ${quote.quoteNumber}`);
                      }
                      fillFrom("quoteId", next);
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
          </div></>}

          {config.expectedDateOptional ? null : (
            <div className="space-y-1.5">
              <Label htmlFor={expectedDateField}>{config.expectedDateLabel}</Label>
              <Input id={expectedDateField} type="date" {...register(expectedDateField)} {...fieldErrorProps(expectedDateField, errors[expectedDateField])} />
              <FieldError name={expectedDateField} message={errorMessage(expectedDateField)} />
            </div>
          )}

          {!wordsOnly && <div className="space-y-1.5">
            <Label htmlFor="projectId">Project</Label>
            <Controller
              control={control}
              name="projectId"
              render={({ field }) => (
                <Combobox
                  ref={field.ref}
                  id="projectId"
                  ariaLabel="Project"
                  options={projectChoices}
                  value={field.value ?? ""}
                  onValueChange={field.onChange}
                  allowClear
                  clearLabel="No project"
                  placeholder="No project"
                  searchPlaceholder="Search project…"
                />
              )}
            />
          </div>}

          {!withoutPrices && <div className={quoteField ? "space-y-1.5" : "space-y-1.5 md:col-span-2"}>
            <Label htmlFor="reference">{config.referenceLabel ?? "Reference"}</Label>
            <Input id="reference" {...register("reference")} {...fieldErrorProps("reference", errors.reference)} />
            <FieldError name="reference" message={errors.reference?.message as string | undefined} />
          </div>}

          {config.expectedDateOptional && (
            <FormRevealField control={control} setValue={setValue} names={["expectedDate"]} label={config.expectedDateLabel} className="md:col-span-3" contentClassName={FIELD_WIDTH.sm}>
              <Input id="expectedDate" aria-label={config.expectedDateLabel} type="date" {...register("expectedDate")} {...fieldErrorProps("expectedDate", errors.expectedDate)} />
              <FieldError name="expectedDate" message={errorMessage("expectedDate")} />
            </FormRevealField>
          )}
          {config.showSubject && !wordsOnly && (
            <FormRevealField control={control} setValue={setValue} names={["subject"]} label="Subject" className="md:col-span-3" contentClassName={FIELD_WIDTH.lg}>
              <Input id="subject" aria-label="Subject" {...register("subject")} {...fieldErrorProps("subject", errors.subject as { message?: string } | undefined)} />
              <FieldError name="subject" message={errorMessage("subject")} />
            </FormRevealField>
          )}

          {!wordsOnly && extras.headerFields}
          {linkedQuote && (
            <div className="space-y-1 empty:hidden md:col-span-3">
              {!documentId && <AlreadyMade documents={quoteOrders} rest={ALREADY_MADE.fromQuote} />}
              {!documentId && !quoteOrders.length && <AlreadyMade documents={(linkedQuote.withoutOrder ?? []).filter((made) => made.goesAlong)} rest={ALREADY_MADE.willBeOnOrder} className="text-sm text-muted-foreground" />}
              <AlreadyMade documents={(linkedQuote.withoutOrder ?? []).filter((made) => !made.goesAlong || quoteOrders.length > 0)} rest={ALREADY_MADE.notOnOrder} />
            </div>
          )}
        </div>
      }
      beforeLines={sectionSlots.beforeLines}
      afterLines={sectionSlots.afterLines}
      linesTitle="Line items"
      linesActions={<LineColumnsMenu {...colVis.togglesProps} />}
      lines={wordsOnly ? undefined :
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
          plainPrice={withoutPrices ? { field: "unitPrice", label: "", shown: false } : undefined}
          {...colVis.tableProps}
          {...(withoutPrices ? { showDiscounts: false, showLineTaxCodes: false } : {})}
        />
      }
      bottomLeft={wordsOnly ? undefined :
        <DocumentPricingOptions
          control={control}
          defaultTax={withoutPrices ? undefined : { options: taxOptions, value: globalTaxCodeId, onChange: updateGlobalTax }}
          showAmountsIncludeTaxToggle={!withoutPrices}
          showDocumentDiscount={!withoutPrices}
          extra={slots?.pricing?.(slot)}
          currency={<>
            <DocumentCurrencyFields
              ref={currencyFields}
              saved={Boolean(documentId)}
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
              onChange={(field, value, byHand) => setValue(field, value, { shouldDirty: byHand })}
            />
            {issued && <p className="text-xs text-muted-foreground">{otherCurrency(config.kind, state)}</p>}
          </>}
        />
      }
      bottomRight={wordsOnly || withoutPrices ? undefined :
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
        <DocumentFormFooter cancelHref={cancelHref} status={status}>
          <DocumentSaveButton
            issued={issued || wordsOnly}
            issuedPermission={wordsOnly ? undefined : "approve"}
            isSubmitting={isSubmitting}
            onSaveDraft={handleSubmit((values) => save(values, "draft"), onInvalid)}
            onSaveChanges={handleSubmit((values) => save(values, wordsOnly ? "draft" : "issue"), onInvalid)}
          />
        </DocumentFormFooter>
      }
    />
  );
}

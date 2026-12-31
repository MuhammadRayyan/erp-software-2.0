"use client";

import { startCurrency } from "@/modules/currency/rates";
import { CreditLimitNote } from "@/modules/customers/credit-limit-note";
import { NoneYet } from "@/components/none-yet";
import { Held, holds } from "@/components/documents/held-fields";
import type { EditLock } from "@/modules/documents/engine/invoice-edit-lock";
import type { DocumentLink } from "@/lib/document-links";
import { partyOptions } from "@/components/documents/party-options";
import { saveAnswer } from "@/lib/action-result";
import { sectionFormError, sectionServerError, useDocumentSectionSlots } from "@/modules/document-sections/components/document-section-slots";
import type { TermsSectionOption } from "@/modules/document-sections/terms-options";
import { useEffect, useMemo, useRef, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";

import { Controller, useFieldArray, useWatch } from "react-hook-form";
import { useSaveForm } from "@/hooks/use-save-form";

import { SupplyEmirateField } from "@/components/documents/supply-emirate-field";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";

import { Label } from "@/components/ui/label";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { FormRevealField } from "@/components/ui/reveal-field";
import { formatDate, getBusinessTodayIso } from "@/core/format";
import { useItemPricesInCurrency } from "@/modules/currency/use-item-prices-in-currency";
import { projectOptions, projectsForCustomer } from "@/modules/projects/project-options";
import { itemLineText } from "@/modules/inventory/item-line-text";
import { itemPriceInput } from "@/modules/currency/conversion";
import { DocumentCurrencyFields, type DocumentCurrencyFieldsHandle, type DocumentCurrencyOption, type DocumentRateOption } from "@/modules/currency/document-currency-fields";
import { useDefaultTaxCode } from "@/modules/tax/use-default-tax-code";
import type { TaxDefaults } from "@/modules/tax/default-tax-code";
import { CustomFieldInputs, type CustomFieldInputDefinition } from "@/modules/custom-fields/custom-field-inputs";
import {
  buildInitialCustomFieldValues,
  firstMissingRequiredCustomField,
  haveCustomFieldValuesChanged,
} from "@/modules/custom-fields/custom-field-display";
import { useFillFrom } from "@/hooks/use-fill-from";
import { InvoicePartBar } from "@/components/documents/invoice-part-bar";
import { useEditQuestion } from "@/components/documents/edit-question-dialog";
import type { EditAnswers } from "@/modules/documents/edit-question";
import { useMadeMeanwhile } from "@/components/documents/use-made-meanwhile";
import type { InvoicePartOf } from "@/modules/documents/invoice-part";
import { createInvoiceAction, salesInvoicePartAction, updateInvoiceAction, type InvoiceActionResult } from "./actions";
import { invoiceInputSchema, type InvoiceInput } from "./invoice-input";
import type { DocumentStatus, InvoiceSaveIntent } from "./invoice-service";
import { DocumentFormFooter, DocumentSaveButton } from "@/components/document-form-footer";
import {
  DocumentPricingOptions,
  LineColumnsMenu,
  DocumentLineTable,
  DocumentWorkspaceLayout,
  IsolatedDocumentTotals,
  useDocumentColumnVisibility,
} from "@/components/documents";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps, fieldErrorId, applyServerFieldErrors, focusFirstInvalidField, refuseSave } from "@/lib/form-errors";
import { documentDiscountError, newLineTaxCodeId } from "@/components/documents/document-calculations";
import { isDateOnly } from "@/core/dates";
import { dueDateFor, type PaymentTermRules } from "@/modules/payment-terms/terms";
import { FormSelect } from "@/components/ui/select";
import { paymentMethodOptions } from "@/modules/documents/payment-methods";
import { EInvoiceDraftHint } from "@/modules/einvoicing/ui/draft-hint";


type CustomerOption = { id: string; name: string; isActive?: boolean; defaultCurrencyCode: string | null; paymentTermsDays: number; paymentTermsId?: string | null; creditLimitMinor: number | null };
type AccountOption = { id: string; name: string };
type TaxCodeOption = { id: string; name: string; rateBasisPoints: number; vatCategory?: string | null };
type ProjectOption = { id: string; code: string; name: string; customerId: string | null };
type ItemOption = { id: string; sku: string | null; name: string; description: string | null; salesPriceMinor: number | null; salesAccountId: string };
type OrderOption = { id: string; orderNumber: string; customerId: string; date?: string; customerReference?: string; currencyCode?: string };
type QuoteOption = { id: string; quoteNumber: string; customerId: string; date?: string };

export function InvoiceForm({
  onDefaultSave,
  businessId,
  invoiceId,
  documentStatus = "draft",
  customers,
  partOf,
  paymentTerms,
  salesAccounts,
  defaultSalesAccountId,
  taxCodes,
  taxDefaults,
  projects,
  items,
  orders,
  quotes,
  currency,
  currencies,
  rates,
  initial,
  customFields = [],
  customFieldValues,
  lineCustomFields = [],
  termsOptions = [],
  eInvoicingActive = false,
  showSupplyEmirate = false,
  held,
}: {
  /** What can't be changed on it (`invoiceEditLock`): those fields are grey. */
  held?: EditLock["held"];
  termsOptions?: TermsSectionOption[];
  /** E-invoicing is on: the form shows what the invoice's e-invoice would still miss. */
  eInvoicingActive?: boolean;
  /** Its VAT is reported in another emirate than the one in Settings. */
  showSupplyEmirate?: boolean;
  onDefaultSave?: (values: any, customValues: Record<string, string>) => Promise<{ error?: string; fieldErrors?: any } | undefined>;
  businessId: string;
  invoiceId?: string;
  documentStatus?: DocumentStatus;
  /** A new one made from an order, quote or pro forma: how much of it is asked on top. */
  partOf?: InvoicePartOf | null;
  customers: CustomerOption[];
  /** The due date of a draft follows its date and customer. */
  paymentTerms?: PaymentTermRules;
  salesAccounts: AccountOption[];
  /** What a new line posts to (`defaultInvoiceLineAccountId`); the Account column shows only when a line differs. */
  defaultSalesAccountId: string;
  taxCodes: TaxCodeOption[];
  /** New invoices only: the default tax follows the date. */
  taxDefaults?: TaxDefaults;
  projects: ProjectOption[];
  items: ItemOption[];
  orders?: OrderOption[];
  quotes?: QuoteOption[];
  currency: string;
  currencies: DocumentCurrencyOption[];
  rates: DocumentRateOption[];
  initial: InvoiceInput;
  customFields?: CustomFieldInputDefinition[];
  customFieldValues?: Record<string, string>;
  lineCustomFields?: CustomFieldInputDefinition[];
  /** Active non-cash bank accounts the customer can pay into. */
}) {
  const [serverError, setServerError] = useState("");
  const [errorLinks, setErrorLinks] = useState<readonly DocumentLink[]>();
  const [customerList, setCustomerList] = useState(customers);
  const [projectList, setProjectList] = useState(projects);
  const [itemList, setItemList] = useState(items);
  useEffect(() => { setCustomerList(customers); }, [customers]);
  useEffect(() => { setProjectList(projects); }, [projects]);
  useEffect(() => { setItemList(items); }, [items]);

  const initialCustomValues = useMemo(
    () => buildInitialCustomFieldValues(customFields, customFieldValues),
    [customFields, customFieldValues],
  );
  const [customValues, setCustomValues] = useState<Record<string, string>>(initialCustomValues);
  // The code last chosen in "Default tax": a new line takes it only when no line has a code.
  const [globalTaxCodeId, setGlobalTaxCodeId] = useState(
    () => initial.lines[0]?.taxCodeId || "",
  );
  const form = useSaveForm<InvoiceInput>({
    resolver: zodResolver(invoiceInputSchema),
    // Validate on submit, then live as the user corrects fields. Blur validation
    // inserted error text that shifted the Save button mid-click.
    mode: "onSubmit",
    reValidateMode: "onChange",
    defaultValues: initial,
  }, {
    beside: { dirty: haveCustomFieldValuesChanged(initialCustomValues, customValues), values: customValues, restore: (values) => setCustomValues(values as Record<string, string>) },
    keep: !onDefaultSave,
  });
  const { register, control, handleSubmit, setError, setValue, getValues, formState: { errors, isSubmitting } } = form;
  const { fields, append, remove, insert, move, replace } = useFieldArray({ control, name: "lines" });
  const fillFrom = useFillFrom(form, initial, !invoiceId && !onDefaultSave && !initial.deliveryNoteId);
  // Why the lines don't fit the part chosen on top yet.
  const partBusy = useRef("");
  const editQuestion = useEditQuestion();
  const meanwhile = useMadeMeanwhile<InvoicePartOf | null>({ setValue, orderField: "salesOrderId", setLines: replace, onFilled: () => { partBusy.current = ""; setServerError(""); } });
  const part = meanwhile.partOf ?? partOf;
  const sectionSlots = useDocumentSectionSlots({ control, setValue, getValues, termsOptions });
  const colVis = useDocumentColumnVisibility({ defaultSalesAccountId, lines: initial.lines });

  function duplicateLine(index: number) {
    const currentLine = getValues(`lines.${index}`);
    insert(index + 1, { ...currentLine });
  }

  const customerId = useWatch({ control, name: "customerId" });
  const currencyCode = useWatch({ control, name: "currencyCode" }) || currency;
  const exchangeRateToBase = useWatch({ control, name: "exchangeRateToBase" }) || "";
  const exchangeRateDate = useWatch({ control, name: "exchangeRateDate" }) || "";
  const exchangeRateSource = useWatch({ control, name: "exchangeRateSource" }) || "";
  const invoiceDate = useWatch({ control, name: "invoiceDate" }) || "";
  // The VAT date is the invoice date, unless the invoice was saved with its own.
  const rateDate = initial.taxDate || invoiceDate;
  const currencyFields = useRef<DocumentCurrencyFieldsHandle>(null);
  const minorUnit = currencies.find((entry) => entry.code === currencyCode)?.minorUnit ?? 2;
  const baseMinorUnit = currencies.find((entry) => entry.code === currency)?.minorUnit ?? 2;

  const availableProjects = useMemo(() => projectsForCustomer(projectList, customerId), [projectList, customerId]);
  // The customer's orders and quotes, plus the ones linked now (still shown after the customer is changed, so the link is visible).
  const linkedOrderId = useWatch({ control, name: "salesOrderId" });
  const linkedQuoteId = useWatch({ control, name: "quoteId" });
  const { order: orderSince } = meanwhile;
  const orderList = useMemo<OrderOption[]>(
    () => [...(orders ?? []), ...(orderSince && !orders?.some((order) => order.id === orderSince.id) ? [{ id: orderSince.id, orderNumber: orderSince.number, customerId: orderSince.partyId }] : [])],
    [orders, orderSince],
  );
  const availableOrders = useMemo(
    () => orderList.filter((o) => !customerId || o.customerId === customerId || o.id === linkedOrderId),
    [orderList, customerId, linkedOrderId],
  );
  const availableQuotes = useMemo(
    () => (quotes ?? []).filter((q) => !customerId || q.customerId === customerId || q.id === linkedQuoteId),
    [quotes, customerId, linkedQuoteId],
  );

  const customerOptions = useMemo(() => partyOptions(customerList), [customerList]);
  const orderOptions = useMemo<ComboboxOption[]>(
    () => availableOrders.map((o) => ({ value: o.id, label: o.orderNumber, description: o.date ? formatDate(o.date) : undefined })),
    [availableOrders],
  );
  const quoteOptions = useMemo<ComboboxOption[]>(
    () => availableQuotes.map((q) => ({ value: q.id, label: q.quoteNumber, description: q.date ? formatDate(q.date) : undefined })),
    [availableQuotes],
  );
  const projectChoices = useMemo(() => projectOptions(availableProjects), [availableProjects]);
  const taxOptions = useMemo<ComboboxOption[]>(
    () => taxCodes.map((t) => ({ value: t.id, label: t.name })),
    [taxCodes],
  );

  const cancelHref = invoiceId ? `/b/${businessId}/sales/invoices/${invoiceId}` : `/b/${businessId}/sales/invoices`;

  function handleCustomerChange(newCustomerId: string, sourceCustomers = customerList) {
    if (documentStatus === "draft" && newCustomerId) {
      const customer = sourceCustomers.find((c) => c.id === newCustomerId);
      const code = startCurrency(currencies, customer?.defaultCurrencyCode, currency);
      if (code !== getValues("currencyCode")) {
        setValue("currencyCode", code);
        setValue("exchangeRateToBase", code === currency ? "1" : "");
        setValue("exchangeRateDate", code === currency ? invoiceDate : "");
        setValue("exchangeRateSource", code === currency ? "Base" : "");
      }
      if (paymentTerms) setValue("dueDate", dueDateFor(invoiceDate || getBusinessTodayIso(), customer, paymentTerms));
    }
  }

  function updateGlobalTax(newTaxId: string) {
    if (!newTaxId) return;
    setGlobalTaxCodeId(newTaxId);
    const currentLines = getValues("lines") ?? [];
    currentLines.forEach((_, i) => setValue(`lines.${i}.taxCodeId`, newTaxId, { shouldDirty: true, shouldTouch: true }));
  }

  useDefaultTaxCode({
    putBackCount: form.unfinished.putBackCount,
    defaults: taxDefaults,
    date: invoiceDate,
    party: null,
    lineCodes: () => (getValues("lines") ?? []).map((line) => line.taxCodeId ?? ""),
    apply: updateGlobalTax,
  });

  const itemRate = currencyCode === currency ? "1" : exchangeRateToBase;
  useItemPricesInCurrency({
    putBackCount: form.unfinished.putBackCount,
    minorUnit,
    rateToBase: itemRate,
    lines: () => (getValues("lines") ?? []).map((line) => ({ itemPriceMinor: itemList.find((item) => item.id === line.itemId)?.salesPriceMinor, unitPrice: line.unitPrice })),
    setPrice: (index, unitPrice) => setValue(`lines.${index}.unitPrice`, unitPrice, { shouldDirty: true }),
  });

  function selectItem(index: number, itemId: string, sourceItems = itemList) {
    const item = sourceItems.find((entry) => entry.id === itemId);
    if (!item) {
      setValue(`lines.${index}.salesAccountId`, defaultSalesAccountId, { shouldDirty: true });
      return;
    }
    setValue(`lines.${index}.description`, itemLineText(item), { shouldDirty: true, shouldTouch: true });
    setValue(`lines.${index}.unitPrice`, itemPriceInput(item.salesPriceMinor ?? 0, minorUnit, itemRate), { shouldDirty: true, shouldTouch: true });
    setValue(`lines.${index}.salesAccountId`, item.salesAccountId, { shouldDirty: true });
  }

  async function save(values: InvoiceInput, intent: InvoiceSaveIntent, afterSave: "view" | "new" | "email" = "view") {
    setServerError("");
    meanwhile.take(undefined);
    const busy = sectionSlots.busy || partBusy.current;
    if (busy) return refuseSave(setError, setServerError, busy);
    const missingCustomField = firstMissingRequiredCustomField(customFields, customValues);
    if (missingCustomField) return refuseSave(setError, setServerError, `"${missingCustomField}" is required.`);
    const discountError = documentDiscountError(values, minorUnit);
    if (discountError) {
      setError("documentDiscountValue", { message: discountError }, { shouldFocus: true });
      return;
    }
    if (await currencyFields.current?.confirmRate() === false) return;

    if (onDefaultSave) {
      const result = await saveAnswer(Promise.resolve(onDefaultSave(values, customValues)));
      if (result?.fieldErrors) {
        applyServerFieldErrors(setError, result.fieldErrors);
        const sectionError = sectionServerError(result.fieldErrors);
        if (sectionError) setServerError(sectionError);
      }
      if (result?.error) {
        setError("root.serverError", { message: result.error });
        setServerError(result.error);
      }
      return;
    }

    let answers: EditAnswers = {};
    let result: InvoiceActionResult;
    do {
      result = await saveAnswer(invoiceId
        ? updateInvoiceAction(businessId, invoiceId, values, intent, customValues, answers)
        : createInvoiceAction(businessId, values, intent, customValues, afterSave));
      if (!result.question) break;
      const answer = await editQuestion.ask(result.question);
      if (!answer) return;
      answers = { ...answers, ...answer };
    } while (true);
    if (result.fieldErrors) {
      applyServerFieldErrors(setError, result.fieldErrors);
      const sectionError = sectionServerError(result.fieldErrors);
      if (sectionError) setServerError(sectionError);
    }
    if (result.error) {
      setError("root.serverError", { message: result.error });
      setErrorLinks(result.links);
      meanwhile.take(result.meanwhile);
      setServerError(result.error);
    }
  }

  // Sections have no inline error slot: say what is wrong above the form.
  function onInvalid(formErrors: Parameters<typeof focusFirstInvalidField>[0]) {
    const sectionError = sectionFormError(formErrors as Record<string, unknown>);
    if (sectionError) setServerError(sectionError);
    focusFirstInvalidField(formErrors);
  }

  return (
    <>
    {editQuestion.dialog}
    <DocumentWorkspaceLayout
      banner={<>
        <UnfinishedBanner unfinished={form.unfinished} />
        {part && (
          <InvoicePartBar
            key={meanwhile.fills}
            of={part}
            load={(choice) => salesInvoicePartAction(businessId, part.source, choice)}
            onPart={(chosen) => {
              replace(chosen.lines as InvoiceInput["lines"]);
              setValue("documentDiscountType", chosen.documentDiscountType, { shouldDirty: true });
              setValue("documentDiscountValue", chosen.documentDiscountValue, { shouldDirty: true });
              setValue("amountsIncludeTax", part.amountsIncludeTax, { shouldDirty: true });
            }}
            onBusy={(why) => { partBusy.current = why; }}
          />
        )}
      </>}
      serverError={serverError}
      serverErrorLinks={errorLinks}
      serverErrorAction={meanwhile.button}
      headerTitle="Invoice details"
      header={
        <div className="grid gap-4 md:grid-cols-3">
          <Held when={holds(held, "party")}>
            <div className="space-y-1.5">
              <Label htmlFor="customerId" required>Customer</Label>
              <Controller
                control={control}
                name="customerId"
                render={({ field }) => (
                  <Combobox ref={field.ref}
                    id="customerId"
                    ariaLabel="Customer"
                    ariaInvalid={!!errors.customerId} ariaDescribedBy={errors.customerId ? fieldErrorId("customerId") : undefined}
                    options={customerOptions} noneYet={<NoneYet kind="customer" />}
                    value={field.value ?? ""}
                    onValueChange={(next) => {
                      field.onChange(next);
                      handleCustomerChange(next);
                    }}
                    placeholder="Choose a customer…"
                    searchPlaceholder="Search customer…"
                  />
                )}
              />
              <FieldError name="customerId" message={errors.customerId?.message} />
              <CreditLimitNote businessId={businessId} customer={customerList.find((customer) => customer.id === customerId)} currency={currency} />
            </div>
          </Held>

          <Held when={holds(held, "order")}>
            <div className="space-y-1.5">
              <Label htmlFor="salesOrderId">Sales order</Label>
              <Controller
                control={control}
                name="salesOrderId"
                render={({ field }) => (
                  <Combobox ref={field.ref}
                    id="salesOrderId"
                    ariaLabel="Sales order"
                    options={orderOptions}
                    value={field.value ?? ""}
                    onValueChange={(next) => {
                      field.onChange(next);
                      const ord = orderList.find((item) => item.id === next);
                      if (ord) {
                        if (!getValues("customerId")) setValue("customerId", ord.customerId);
                        if (!getValues("reference") && ord.customerReference) setValue("reference", ord.customerReference);
                      }
                      fillFrom("orderId", next);
                    }}
                    allowClear
                    clearLabel="No linked sales order"
                    placeholder="No linked sales order"
                    searchPlaceholder="Search order…"
                  />
                )}
              />
            </div>
          </Held>

          <div className="space-y-1.5">
            <Label htmlFor="quoteId">Sales quote</Label>
            <Controller
              control={control}
              name="quoteId"
              render={({ field }) => (
                <Combobox ref={field.ref}
                  id="quoteId"
                  ariaLabel="Sales quote"
                  options={quoteOptions}
                  value={field.value ?? ""}
                  onValueChange={(next) => {
                    field.onChange(next);
                    const q = quotes?.find((item) => item.id === next);
                    if (q) {
                      if (!getValues("customerId")) setValue("customerId", q.customerId);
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

          <Held when={holds(held, "dates")}>
            <div className="space-y-1.5">
              <Label htmlFor="invoiceDate" required>Invoice date</Label>
              <Input
                id="invoiceDate"
                type="date"
                {...register("invoiceDate", {
                  onChange: (event) => {
                    if (documentStatus === "draft" && paymentTerms && isDateOnly(event.target.value)) {
                      setValue("dueDate", dueDateFor(event.target.value, customerList.find((c) => c.id === customerId), paymentTerms));
                    }
                  },
                })}
                {...fieldErrorProps("invoiceDate", errors.invoiceDate)}
              />
              <FieldError name="invoiceDate" message={errors.invoiceDate?.message} />
            </div>
          </Held>

          <div className="space-y-1.5">
            <Label htmlFor="dueDate" required>Due date</Label>
            <Input id="dueDate" type="date" {...register("dueDate")} {...fieldErrorProps("dueDate", errors.dueDate)} />
            <FieldError name="dueDate" message={errors.dueDate?.message} />
          </div>

          {showSupplyEmirate && <Held when={holds(held, "lines")}><SupplyEmirateField control={control as never} /></Held>}

          <Held when={holds(held, "projects")}>
            <div className="space-y-1.5">
              <Label htmlFor="projectId">Project</Label>
              <Controller
                control={control}
                name="projectId"
                render={({ field }) => (
                  <Combobox ref={field.ref}
                    id="projectId"
                    ariaLabel="Project"
                    ariaInvalid={!!errors.projectId} ariaDescribedBy={errors.projectId ? fieldErrorId("projectId") : undefined}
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
              <FieldError name="projectId" message={errors.projectId?.message} />
            </div>
          </Held>

          <div className="space-y-1.5">
            <Label htmlFor="reference">Customer PO no.</Label>
            <Input id="reference" {...register("reference")} {...fieldErrorProps("reference", errors.reference)} />
            <FieldError name="reference" message={errors.reference?.message as string | undefined} />
          </div>

          <FormRevealField control={control} setValue={setValue} names={["subject"]} label="Subject" className="md:col-span-3 self-end" contentClassName={FIELD_WIDTH.lg}>
            <Input id="subject" aria-label="Subject" {...register("subject")} {...fieldErrorProps("subject", errors.subject)} />
            <FieldError name="subject" message={errors.subject?.message} />
          </FormRevealField>

          <FormRevealField control={control} setValue={setValue} names={["paymentMeansCode"]} label="Payment method" className="self-end">
            <FormSelect control={control} name="paymentMeansCode" id="paymentMeansCode" ariaLabel="Payment method" options={paymentMethodOptions(initial.paymentMeansCode)} />
          </FormRevealField>

          <EInvoiceDraftHint businessId={businessId} control={control} active={eInvoicingActive} className="md:col-span-3" />

          {customFields.length > 0 && (
            <CustomFieldInputs
              definitions={customFields}
              values={customValues}
              onChange={(definitionId, value) => setCustomValues((current) => ({ ...current, [definitionId]: value }))}
              className="contents"
            />
          )}
        </div>
      }
      beforeLines={sectionSlots.beforeLines}
      afterLines={sectionSlots.afterLines}
      linesTitle="Line items"
      linesActions={<LineColumnsMenu {...colVis.togglesProps} />}
      lines={
        <DocumentLineTable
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
              salesAccountId: defaultSalesAccountId,
              // The last line's code: what "Default tax" shows when the lines agree.
              taxCodeId: newLineTaxCodeId(getValues("lines"), globalTaxCodeId),
              projectId: "",
              discountType: "none",
              discountValue: "0",
              ...custom,
            })
          }
          onRemove={remove}
          onDuplicate={duplicateLine}
          onMove={move}
          items={itemList}
          onItemSelect={selectItem}
          accounts={salesAccounts}
          accountFieldName="salesAccountId"
          taxCodes={taxCodes}
          projects={availableProjects}
          currencyCode={currencyCode}
          minorUnit={minorUnit}
          itemRate={itemRate}
          lineCustomFields={lineCustomFields}
          held={held}
          {...colVis.tableProps}
        />
      }
      bottomLeft={
        <>
          <Held when={holds(held, "lines")}><DocumentPricingOptions
            control={control}
            defaultTax={{ options: taxOptions, value: globalTaxCodeId, onChange: updateGlobalTax }}
            showAmountsIncludeTaxToggle
            showDocumentDiscount
            currency={
              <DocumentCurrencyFields
              ref={currencyFields}
              saved={Boolean(invoiceId)}
              compact
              baseCurrencyCode={currency}
              currencies={currencies}
              rates={rates}
              currencyCode={currencyCode}
              exchangeRateToBase={exchangeRateToBase}
              exchangeRateDate={exchangeRateDate}
              exchangeRateSource={exchangeRateSource}
              relevantDate={rateDate}
              disabled={documentStatus === "posted"}
              followsDate
              onChange={(field, value, byHand) => setValue(field, value, { shouldDirty: byHand })}
            />
            }
          /></Held>

        </>
      }
      bottomRight={
        <IsolatedDocumentTotals
          control={control}
          taxCodes={taxCodes}
          currencyCode={currencyCode}
          minorUnit={minorUnit}
          creditLabel="Customer credit"
          baseCurrencyCode={currency}
          baseMinorUnit={baseMinorUnit}
          exchangeRateToBase={exchangeRateToBase}
        />
      }
      afterBottom={sectionSlots.termsEditor}
      footer={
        <DocumentFormFooter cancelHref={cancelHref} status={documentStatus}>
          <DocumentSaveButton
            issued={documentStatus === "posted"}
            issuedPermission="post"
            isSubmitting={isSubmitting}
            onSaveDraft={handleSubmit((values) => save(values, "draft"), onInvalid)}
            onSaveChanges={handleSubmit((values) => save(values, "post"), onInvalid)}
          />
        </DocumentFormFooter>
      }
    />
    </>
  );
}

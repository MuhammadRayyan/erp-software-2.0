"use client";

import { sectionFormError, sectionServerError, useDocumentSectionSlots } from "@/modules/document-sections/components/document-section-slots";
import type { TermsSectionOption } from "@/modules/document-sections/terms-options";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";

import { Controller, useFieldArray, useForm, useWatch } from "react-hook-form";

import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";

import { Label } from "@/components/ui/label";
import { formatDate, getBusinessTodayIso } from "@/core/format";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { DocumentCurrencyFields, type DocumentCurrencyOption, type DocumentRateOption } from "@/modules/currency/document-currency-fields";
import { CustomFieldInputs, type CustomFieldInputDefinition } from "@/modules/custom-fields/custom-field-inputs";
import {
  buildInitialCustomFieldValues,
  firstMissingRequiredCustomField,
  haveCustomFieldValuesChanged,
} from "@/modules/custom-fields/custom-field-display";
import { createInvoiceAction, updateInvoiceAction } from "./actions";
import { invoiceInputSchema, type InvoiceInput } from "./invoice-input";
import type { DocumentStatus, InvoiceSaveIntent } from "./invoice-service";
import { emirateLabels, emirates } from "@/modules/tax/uae-vat-config";
import { PAYMENT_MEANS_CODES } from "@/modules/einvoicing/domain/codelists";
import { CustomerEInvoiceNotice } from "@/modules/einvoicing/ui/customer-readiness-notice";
import { DocumentFormFooter, DocumentSaveButton } from "@/components/document-form-footer";
import { SelectNative } from "@/components/ui/select-native";
import {
  DocumentPricingOptions,
  LineColumnsMenu,
  DocumentLineTable,
  DocumentWorkspaceLayout,
  IsolatedDocumentTotals,
  useDocumentColumnVisibility,
} from "@/components/documents";
import { DraftRecoveryBanner } from "@/components/documents/draft-recovery-banner";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { useFormDraftRecovery } from "@/hooks/use-form-draft-recovery";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps, fieldErrorId, applyServerFieldErrors, focusFirstInvalidField } from "@/lib/form-errors";
import { InfoTip } from "@/components/ui/info-tip";

type CustomerOption = { id: string; name: string; defaultCurrencyCode: string | null; paymentTermsDays: number; creditLimitMinor: number | null };
type AccountOption = { id: string; name: string };
type TaxCodeOption = { id: string; name: string; rateBasisPoints: number; vatCategory?: string | null };
type ProjectOption = { id: string; code: string; name: string; customerId: string | null };
type ItemOption = { id: string; sku: string | null; name: string; salesPriceMinor: number | null; salesAccountId: string };
type OrderOption = { id: string; orderNumber: string; customerId: string; date?: string };
type QuoteOption = { id: string; quoteNumber: string; customerId: string; date?: string };

export function InvoiceForm({
  onDefaultSave,
  businessId,
  invoiceId,
  isPrefilled = false,
  documentStatus = "draft",
  customers,
  salesAccounts,
  taxCodes,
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
  bankAccounts = [],
  termsOptions = [],
}: {
  termsOptions?: TermsSectionOption[];
  onDefaultSave?: (values: any, customValues: Record<string, string>) => Promise<{ error?: string; fieldErrors?: any } | undefined>;
  businessId: string;
  invoiceId?: string;
  isPrefilled?: boolean;
  documentStatus?: DocumentStatus;
  customers: CustomerOption[];
  salesAccounts: AccountOption[];
  taxCodes: TaxCodeOption[];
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
  bankAccounts?: { id: string; name: string; iban: string | null }[];
}) {
  const router = useRouter();
  const [serverError, setServerError] = useState("");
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
  const [globalTaxCodeId, setGlobalTaxCodeId] = useState(
    () => initial.lines[0]?.taxCodeId || taxCodes.find((taxCode) => taxCode.rateBasisPoints === 500)?.id || taxCodes[0]?.id || "",
  );
  const form = useForm<InvoiceInput>({
    resolver: zodResolver(invoiceInputSchema),
    // Validate on submit, then live as the user corrects fields. Blur validation
    // inserted error text that shifted the Save button mid-click.
    mode: "onSubmit",
    reValidateMode: "onChange",
    defaultValues: initial,
  });
  const { register, control, handleSubmit, reset, watch, setError, setValue, getValues, formState: { errors, isSubmitting, isDirty, isSubmitSuccessful } } = form;
  const customDirty = haveCustomFieldValuesChanged(initialCustomValues, customValues);
  useUnsavedChanges((isDirty || customDirty) && !isSubmitSuccessful);
  const draftRecovery = useFormDraftRecovery({
    storageKey: `erp-draft:${businessId}:sales-invoice:new`,
    enabled: !invoiceId && !onDefaultSave && !isPrefilled,
    watch,
    reset,
    isDirty,
    isSubmitSuccessful,
  });
  const { fields, append, remove, insert, move } = useFieldArray({ control, name: "lines" });
  const sectionSlots = useDocumentSectionSlots({ control, setValue, termsOptions });
  const colVis = useDocumentColumnVisibility({ lines: initial.lines });

  function duplicateLine(index: number) {
    const currentLine = getValues(`lines.${index}`);
    insert(index + 1, { ...currentLine });
  }
  function moveLineUp(index: number) {
    if (index > 0) move(index, index - 1);
  }
  function moveLineDown(index: number) {
    if (index < fields.length - 1) move(index, index + 1);
  }

  const customerId = useWatch({ control, name: "customerId" });
  const currencyCode = useWatch({ control, name: "currencyCode" }) || currency;
  const exchangeRateToBase = useWatch({ control, name: "exchangeRateToBase" }) || "";
  const exchangeRateDate = useWatch({ control, name: "exchangeRateDate" }) || "";
  const exchangeRateSource = useWatch({ control, name: "exchangeRateSource" }) || "";
  const invoiceDate = useWatch({ control, name: "invoiceDate" }) || "";
  const taxDate = useWatch({ control, name: "taxDate" }) || invoiceDate;
  const minorUnit = currencies.find((entry) => entry.code === currencyCode)?.minorUnit ?? 2;
  const baseMinorUnit = currencies.find((entry) => entry.code === currency)?.minorUnit ?? 2;

  const availableProjects = useMemo(
    () =>
      projectList.filter((project) => {
        if (!customerId) return true;
        const cids = (project as any).customerIds as string[] | undefined;
        if (cids && cids.length > 0) return cids.includes(customerId);
        return !project.customerId || project.customerId === customerId;
      }),
    [projectList, customerId],
  );
  const availableOrders = useMemo(
    () => (orders ?? []).filter((o) => !customerId || o.customerId === customerId),
    [orders, customerId],
  );
  const availableQuotes = useMemo(
    () => (quotes ?? []).filter((q) => !customerId || q.customerId === customerId),
    [quotes, customerId],
  );

  const customerOptions = useMemo<ComboboxOption[]>(
    () => customerList.map((c) => ({ value: c.id, label: c.name })),
    [customerList],
  );
  const orderOptions = useMemo<ComboboxOption[]>(
    () => availableOrders.map((o) => ({ value: o.id, label: o.orderNumber, description: o.date ? formatDate(o.date) : undefined })),
    [availableOrders],
  );
  const quoteOptions = useMemo<ComboboxOption[]>(
    () => availableQuotes.map((q) => ({ value: q.id, label: q.quoteNumber, description: q.date ? formatDate(q.date) : undefined })),
    [availableQuotes],
  );
  const projectOptions = useMemo<ComboboxOption[]>(
    () => availableProjects.map((p) => ({ value: p.id, label: `${p.code} — ${p.name}`, keywords: [p.code, p.name] })),
    [availableProjects],
  );
  const taxOptions = useMemo<ComboboxOption[]>(
    () => taxCodes.map((t) => ({ value: t.id, label: t.name })),
    [taxCodes],
  );

  const cancelHref = invoiceId ? `/b/${businessId}/sales/invoices/${invoiceId}` : `/b/${businessId}/sales/invoices`;
  const defaultSalesAccountId = salesAccounts[0]?.id ?? "";

  function handleCustomerChange(newCustomerId: string, sourceCustomers = customerList) {
    if (documentStatus === "draft" && newCustomerId) {
      const customer = sourceCustomers.find((c) => c.id === newCustomerId);
      const code = customer?.defaultCurrencyCode ?? currency;
      if (code !== getValues("currencyCode")) {
        setValue("currencyCode", code);
        setValue("exchangeRateToBase", code === currency ? "1" : "");
        setValue("exchangeRateDate", code === currency ? (taxDate || invoiceDate) : "");
        setValue("exchangeRateSource", code === currency ? "Base" : "");
      }
      if (customer?.paymentTermsDays) {
        const baseDate = invoiceDate || getBusinessTodayIso();
        const d = new Date(baseDate);
        if (!Number.isNaN(d.valueOf())) {
          d.setDate(d.getDate() + customer.paymentTermsDays);
          setValue("dueDate", d.toISOString().slice(0, 10));
        }
      }
    }
  }

  function updateGlobalTax(newTaxId: string) {
    if (!newTaxId) return;
    setGlobalTaxCodeId(newTaxId);
    const currentLines = getValues("lines") ?? [];
    currentLines.forEach((_, i) => setValue(`lines.${i}.taxCodeId`, newTaxId, { shouldDirty: true, shouldTouch: true }));
  }

  function selectItem(index: number, itemId: string, sourceItems = itemList) {
    const item = sourceItems.find((entry) => entry.id === itemId);
    if (!item) {
      setValue(`lines.${index}.salesAccountId`, defaultSalesAccountId, { shouldDirty: true });
      return;
    }
    setValue(`lines.${index}.description`, item.name, { shouldDirty: true, shouldTouch: true });
    setValue(`lines.${index}.unitPrice`, minorToCurrencyInput(item.salesPriceMinor ?? 0, minorUnit), { shouldDirty: true, shouldTouch: true });
    setValue(`lines.${index}.salesAccountId`, item.salesAccountId, { shouldDirty: true });
  }

  async function save(values: InvoiceInput, intent: InvoiceSaveIntent, afterSave: "view" | "new" | "email" = "view") {
    setServerError("");
    const missingCustomField = firstMissingRequiredCustomField(customFields, customValues);
    if (missingCustomField) {
      setServerError(`"${missingCustomField}" is required.`);
      return;
    }

    draftRecovery.clearDraft();

    if (onDefaultSave) {
      const result = await onDefaultSave(values, customValues);
      if (result?.fieldErrors || result?.error) {
        draftRecovery.preserveDraft(values);
      }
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

    const result = invoiceId
      ? await updateInvoiceAction(businessId, invoiceId, values, intent, customValues)
      : await createInvoiceAction(businessId, values, intent, customValues, afterSave);
    if (result.fieldErrors || result.error) {
      draftRecovery.preserveDraft(values);
    }
    if (result.fieldErrors) {
      applyServerFieldErrors(setError, result.fieldErrors);
      const sectionError = sectionServerError(result.fieldErrors);
      if (sectionError) setServerError(sectionError);
    }
    if (result.error) {
      setError("root.serverError", { message: result.error });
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
      headerTitle="Invoice details"
      header={
        <div className="grid gap-4 md:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="customerId">Customer</Label>
            <Controller
              control={control}
              name="customerId"
              render={({ field }) => (
                <Combobox ref={field.ref}
                  id="customerId"
                  ariaLabel="Customer"
                  ariaInvalid={!!errors.customerId} ariaDescribedBy={errors.customerId ? fieldErrorId("customerId") : undefined}
                  options={customerOptions}
                  value={field.value ?? ""}
                  onValueChange={(next) => {
                    field.onChange(next);
                    handleCustomerChange(next);
                  }}
                  placeholder="Choose a customer…"
                  searchPlaceholder="Search customer..."
                />
              )}
            />
            <FieldError name="customerId" message={errors.customerId?.message} />
            <CustomerEInvoiceNotice businessId={businessId} customerId={customerId} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="salesOrderId">Sales order <span className="font-normal text-muted-foreground">(optional)</span></Label>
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
                    const ord = orders?.find((item) => item.id === next);
                    if (ord) {
                      if (!getValues("customerId")) setValue("customerId", ord.customerId);
                      if (!getValues("reference")) setValue("reference", `Order ${ord.orderNumber}`);
                    }
                  }}
                  allowClear
                  clearLabel="No linked sales order"
                  placeholder="No linked sales order"
                  searchPlaceholder="Search order..."
                />
              )}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="quoteId">Sales quote <span className="font-normal text-muted-foreground">(optional)</span></Label>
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
                      if (!getValues("reference")) setValue("reference", `Quote ${q.quoteNumber}`);
                    }
                  }}
                  allowClear
                  clearLabel="No linked quote"
                  placeholder="No linked quote"
                  searchPlaceholder="Search quote..."
                />
              )}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="invoiceDate">Invoice date</Label>
            <Input
              id="invoiceDate"
              type="date"
              {...register("invoiceDate", {
                onChange: (event) => {
                  if (documentStatus === "draft") {
                    const customer = customerList.find((c) => c.id === customerId);
                    if (customer?.paymentTermsDays && event.target.value) {
                      const d = new Date(event.target.value);
                      if (!Number.isNaN(d.valueOf())) {
                        d.setDate(d.getDate() + customer.paymentTermsDays);
                        setValue("dueDate", d.toISOString().slice(0, 10));
                      }
                    }
                  }
                },
              })}
              {...fieldErrorProps("invoiceDate", errors.invoiceDate)}
            />
            <FieldError name="invoiceDate" message={errors.invoiceDate?.message} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="taxDate">VAT tax date</Label>
            <Input id="taxDate" type="date" {...register("taxDate")} {...fieldErrorProps("taxDate", errors.taxDate)} />
            <FieldError name="taxDate" message={errors.taxDate?.message} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="dueDate">Due date</Label>
            <Input id="dueDate" type="date" {...register("dueDate")} {...fieldErrorProps("dueDate", errors.dueDate)} />
            <FieldError name="dueDate" message={errors.dueDate?.message} />
          </div>

          <DocumentCurrencyFields
            baseCurrencyCode={currency}
            currencies={currencies}
            rates={rates}
            currencyCode={currencyCode}
            exchangeRateToBase={exchangeRateToBase}
            exchangeRateDate={exchangeRateDate}
            exchangeRateSource={exchangeRateSource}
            relevantDate={taxDate || invoiceDate}
            disabled={documentStatus === "posted"}
            onChange={(field, value) => setValue(field, value)}
          />

          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              <Label htmlFor="supplyEmirate">Supply Emirate</Label>
              <InfoTip label="About supply emirate">The emirate where the supply takes place. It decides which box of the VAT return standard-rated sales go into. Leave it on the business default unless this sale is different.</InfoTip>
            </div>
            <SelectNative id="supplyEmirate" {...register("supplyEmirate")}>
              <option value="">Use business default</option>
              {emirates.map((emirate) => (
                <option key={emirate} value={emirate}>{emirateLabels[emirate]}</option>
              ))}
            </SelectNative>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="paymentMeansCode">Payment method <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <SelectNative id="paymentMeansCode" {...register("paymentMeansCode")}>
              <option value="">Not specified</option>
              {PAYMENT_MEANS_CODES.map((means) => (
                <option key={means.code} value={means.code}>{means.name}</option>
              ))}
            </SelectNative>
          </div>

          {bankAccounts.length > 0 && (
            <div className="space-y-1.5">
              <Label htmlFor="paymentBankAccountId">Pay into <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <SelectNative id="paymentBankAccountId" {...register("paymentBankAccountId")}>
                <option value="">Not specified</option>
                {bankAccounts.map((account) => (
                  <option key={account.id} value={account.id}>{account.name}{account.iban ? ` — ${account.iban}` : ""}</option>
                ))}
              </SelectNative>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="projectId">Project <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Controller
              control={control}
              name="projectId"
              render={({ field }) => (
                <Combobox ref={field.ref}
                  id="projectId"
                  ariaLabel="Project"
                  ariaInvalid={!!errors.projectId} ariaDescribedBy={errors.projectId ? fieldErrorId("projectId") : undefined}
                  options={projectOptions}
                  value={field.value ?? ""}
                  onValueChange={field.onChange}
                  allowClear
                  clearLabel="No project"
                  placeholder="No project"
                  searchPlaceholder="Search project..."
                />
              )}
            />
            <FieldError name="projectId" message={errors.projectId?.message} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="reference">Reference <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Input id="reference" {...register("reference")} />
          </div>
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
              taxCodeId: globalTaxCodeId,
              projectId: "",
              discountType: "none",
              discountValue: "0",
              ...custom,
            })
          }
          onRemove={remove}
          onDuplicate={duplicateLine}
          onMoveUp={moveLineUp}
          onMoveDown={moveLineDown}
          items={itemList}
          onItemSelect={selectItem}
          accounts={salesAccounts}
          accountFieldName="salesAccountId"
          taxCodes={taxCodes}
          projects={availableProjects}
          currencyCode={currencyCode}
          minorUnit={minorUnit}
          lineCustomFields={lineCustomFields}
          {...colVis.tableProps}
        />
      }
      bottomLeft={
        <>
          <DocumentPricingOptions
            control={control}
            defaultTax={{ options: taxOptions, value: globalTaxCodeId, onChange: updateGlobalTax }}
            showAmountsIncludeTaxToggle
            showDocumentDiscount
          />

          {customFields.length > 0 && (
            <div className="form-section">
              <h3 className="text-sm font-semibold">Custom Fields</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">Fields defined in Settings → Custom Fields.</p>
              <CustomFieldInputs
                definitions={customFields}
                values={customValues}
                onChange={(definitionId, value) => setCustomValues((current) => ({ ...current, [definitionId]: value }))}
                className="mt-4 grid gap-4 sm:grid-cols-2"
              />
            </div>
          )}
        </>
      }
      bottomRight={
        <IsolatedDocumentTotals
          control={control}
          taxCodes={taxCodes}
          currencyCode={currencyCode}
          minorUnit={minorUnit}
          creditLabel="Advance credit"
          baseCurrencyCode={currency}
          baseMinorUnit={baseMinorUnit}
          exchangeRateToBase={exchangeRateToBase}
        />
      }
      afterBottom={sectionSlots.termsEditor}
      footer={
        <DocumentFormFooter onCancel={() => router.push(cancelHref)} status={documentStatus}>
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

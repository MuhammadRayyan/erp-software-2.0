"use client";

import { partyOptions } from "@/components/documents/party-options";
import { saveAnswer } from "@/lib/action-result";
import { sectionFormError, sectionServerError, useDocumentSectionSlots } from "@/modules/document-sections/components/document-section-slots";
import type { TermsSectionOption } from "@/modules/document-sections/terms-options";
import { SUPPLIER_CREATED_EVENT, type SupplierCreatedDetail } from "@/modules/suppliers/supplier-events";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";

import { Controller, useFieldArray, useWatch } from "react-hook-form";
import { useSaveForm } from "@/hooks/use-save-form";

import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";

import { Label } from "@/components/ui/label";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { FormRevealField } from "@/components/ui/reveal-field";
import { getBusinessTodayIso } from "@/core/format";
import { useItemPricesInCurrency } from "@/modules/currency/use-item-prices-in-currency";
import { itemPriceInput } from "@/modules/currency/conversion";
import { savePurchaseInvoiceAction } from "./actions";
import {
  purchaseInvoiceInputSchema,
  type PurchaseInvoiceInput,
} from "./purchase-invoice-input";
import type { PurchaseInvoiceIntent, PurchaseInvoiceStatus } from "./purchase-invoice-service";
import {
  DocumentCurrencyFields,
  type DocumentCurrencyOption,
  type DocumentRateOption,
} from "@/modules/currency/document-currency-fields";
import { DocumentFormFooter, DocumentSaveButton } from "@/components/document-form-footer";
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
import { useDocumentFormExtras } from "@/modules/documents/use-document-form-extras";
import type { DocumentFormExtras } from "@/modules/documents/document-extras-input";
import { useFormDraftRecovery } from "@/hooks/use-form-draft-recovery";
import { dueDateFor, type PaymentTermRules } from "@/modules/payment-terms/terms";
import { useDefaultTaxCode } from "@/modules/tax/use-default-tax-code";
import type { TaxDefaults } from "@/modules/tax/default-tax-code";
import type { CustomFieldInputDefinition } from "@/modules/custom-fields/custom-field-inputs";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps, fieldErrorId, applyServerFieldErrors, focusFirstInvalidField, refuseSave } from "@/lib/form-errors";
import { documentDiscountError, newLineTaxCodeId } from "@/components/documents/document-calculations";
import { isDateOnly } from "@/core/dates";

type AccountOption = { id: string; name: string };
type TaxOption = {
  id: string;
  rateBasisPoints: number;
  name: string;
  vatCategory: string;
};
type Option = { id: string; name: string; isActive?: boolean; defaultCurrencyCode?: string | null; paymentTermsDays?: number; paymentTermsId?: string | null; countryCode?: string | null; trn?: string | null };
type OrderOption = { id: string; orderNumber: string; supplierId: string };
type ProjectOption = { id: string; code: string; name: string };
type ItemOption = {
  id: string;
  sku: string | null;
  name: string;
  purchasePriceMinor: number | null;
  inventoryAssetAccountId: string;
};

export function PurchaseInvoiceForm({
  businessId,
  invoiceId,
  isPrefilled = false,
  documentStatus = "draft",
  suppliers,
  paymentTerms,
  expenseAccounts,
  taxCodes,
  taxDefaults,
  orders,
  projects,
  items,
  currency,
  currencies,
  rates,
  initial,
  lineCustomFields = [],
  termsOptions = [],
  formExtras,
}: {
  termsOptions?: TermsSectionOption[];
  /** PDF template choices and header custom fields (getDocumentFormExtras). */
  formExtras?: DocumentFormExtras;
  businessId: string;
  invoiceId?: string;
  isPrefilled?: boolean;
  documentStatus?: PurchaseInvoiceStatus;
  suppliers: Option[];
  /** The due date of a draft follows its date and supplier. */
  paymentTerms?: PaymentTermRules;
  expenseAccounts: AccountOption[];
  taxCodes: TaxOption[];
  /** New invoices only: the default tax follows the date and the supplier. */
  taxDefaults?: TaxDefaults;
  orders: OrderOption[];
  projects: ProjectOption[];
  items: ItemOption[];
  currency: string;
  currencies: DocumentCurrencyOption[];
  rates: DocumentRateOption[];
  initial: PurchaseInvoiceInput;
  lineCustomFields?: CustomFieldInputDefinition[];
}) {
  const router = useRouter();
  const [serverError, setServerError] = useState("");
  const [supplierList, setSupplierList] = useState(suppliers);
  const [projectList, setProjectList] = useState(projects);
  const [itemList, setItemList] = useState(items);
  useEffect(() => { setSupplierList(suppliers); }, [suppliers]);
  useEffect(() => { setProjectList(projects); }, [projects]);
  useEffect(() => { setItemList(items); }, [items]);

  // The code last chosen in "Default tax": a new line takes it only when no line has a code.
  const [globalTaxCodeId, setGlobalTaxCodeId] = useState(
    () => initial.lines[0]?.taxCodeId || "",
  );
  const form = useSaveForm<PurchaseInvoiceInput>({
    resolver: zodResolver(purchaseInvoiceInputSchema),
    // Validate on submit, then live as the user corrects fields. Blur validation
    // inserted error text that shifted the Save button mid-click.
    mode: "onSubmit",
    reValidateMode: "onChange",
    defaultValues: initial,
  });
  const {
    register,
    control,
    handleSubmit,
    reset,
    watch,
    setError,
    setValue,
    getValues,
    formState: { errors, isSubmitting, isDirty, isSubmitSuccessful },
  } = form;
  const extras = useDocumentFormExtras(formExtras);
  // A supplier added elsewhere on the page (Add supplier on an uploaded bill) is selected here.
  useEffect(() => {
    const select = (event: Event) => {
      const { supplier: created, keepDueDate } = (event as CustomEvent<SupplierCreatedDetail>).detail;
      setSupplierList((list) => list.some((supplier) => supplier.id === created.id)
        ? list
        : [...list, created].sort((a, b) => a.name.localeCompare(b.name)));
      setValue("supplierId", created.id, { shouldDirty: true, shouldValidate: true });
      if (paymentTerms && !keepDueDate) setValue("dueDate", dueDateFor(getValues("invoiceDate") || getBusinessTodayIso(), created, paymentTerms), { shouldDirty: true });
    };
    window.addEventListener(SUPPLIER_CREATED_EVENT, select);
    return () => window.removeEventListener(SUPPLIER_CREATED_EVENT, select);
  }, [setValue, getValues, paymentTerms]);
  const keepsDraft = !invoiceId && !isPrefilled;
  useUnsavedChanges((isDirty || extras.dirty) && !isSubmitSuccessful, { draftKept: keepsDraft });
  const draftRecovery = useFormDraftRecovery({
    storageKey: `erp-draft:${businessId}:purchase-invoice:new`,
    enabled: keepsDraft,
    watch,
    reset,
    isDirty,
    isSubmitSuccessful,
  });
  const { fields, append, remove, insert, move } = useFieldArray({ control, name: "lines" });
  const sectionSlots = useDocumentSectionSlots({ control, setValue, getValues, termsOptions });
  const colVis = useDocumentColumnVisibility({ lineTaxCodes: false, lines: initial.lines });

  function duplicateLine(index: number) {
    const currentLine = getValues(`lines.${index}`);
    insert(index + 1, { ...currentLine });
  }

  const supplierId = useWatch({ control, name: "supplierId" });
  const currencyCode = useWatch({ control, name: "currencyCode" }) || currency;
  const exchangeRateToBase = useWatch({ control, name: "exchangeRateToBase" }) || "";
  const exchangeRateDate = useWatch({ control, name: "exchangeRateDate" }) || "";
  const exchangeRateSource = useWatch({ control, name: "exchangeRateSource" }) || "";
  const invoiceDate = useWatch({ control, name: "invoiceDate" }) || "";
  // The VAT date is the invoice date (as on sales invoices); the field isn't shown.
  const taxDate = invoiceDate;
  const minorUnit = currencies.find((entry) => entry.code === currencyCode)?.minorUnit ?? 2;
  const baseMinorUnit = currencies.find((entry) => entry.code === currency)?.minorUnit ?? 2;

  const supplierOptions = useMemo(() => partyOptions(supplierList), [supplierList]);
  // The supplier's orders, plus the one linked now (still shown after the supplier is changed, so the link is visible).
  const linkedOrderId = useWatch({ control, name: "purchaseOrderId" });
  const availableOrders = useMemo(
    () => orders.filter((order) => !supplierId || order.supplierId === supplierId || order.id === linkedOrderId),
    [orders, supplierId, linkedOrderId],
  );
  const orderOptions = useMemo<ComboboxOption[]>(
    () => availableOrders.map((order) => ({ value: order.id, label: order.orderNumber })),
    [availableOrders],
  );
  const projectOptions = useMemo<ComboboxOption[]>(
    () => projectList.map((p) => ({ value: p.id, label: `${p.code} — ${p.name}`, keywords: [p.code, p.name] })),
    [projectList],
  );
  const taxOptions = useMemo<ComboboxOption[]>(
    () => taxCodes.map((t) => ({ value: t.id, label: t.name })),
    [taxCodes],
  );

  function updateGlobalTax(newTaxId: string) {
    if (!newTaxId) return;
    setGlobalTaxCodeId(newTaxId);
    const currentLines = getValues("lines") ?? [];
    currentLines.forEach((_, i) => setValue(`lines.${i}.taxCodeId`, newTaxId, { shouldDirty: true, shouldTouch: true }));
  }

  useDefaultTaxCode({
    defaults: taxDefaults,
    date: invoiceDate,
    party: supplierList.find((supplier) => supplier.id === supplierId),
    lineCodes: () => (getValues("lines") ?? []).map((line) => line.taxCodeId ?? ""),
    apply: updateGlobalTax,
  });

  const itemRate = currencyCode === currency ? "1" : exchangeRateToBase;
  useItemPricesInCurrency({
    minorUnit,
    rateToBase: itemRate,
    lines: () => (getValues("lines") ?? []).map((line) => ({ itemPriceMinor: itemList.find((item) => item.id === line.itemId)?.purchasePriceMinor, unitPrice: line.unitPrice })),
    setPrice: (index, unitPrice) => setValue(`lines.${index}.unitPrice`, unitPrice, { shouldDirty: true }),
  });

  const defaultExpense = expenseAccounts[0]?.id ?? "";
  function selectItem(index: number, itemId: string, sourceItems = itemList) {
    const item = sourceItems.find((entry) => entry.id === itemId);
    if (!item) {
      setValue(`lines.${index}.expenseAccountId`, defaultExpense, { shouldDirty: true });
      return;
    }
    setValue(`lines.${index}.description`, item.name, { shouldDirty: true, shouldTouch: true });
    setValue(
      `lines.${index}.unitPrice`,
      itemPriceInput(item.purchasePriceMinor ?? 0, minorUnit, itemRate),
      { shouldDirty: true, shouldTouch: true },
    );
    setValue(
      `lines.${index}.expenseAccountId`,
      item.inventoryAssetAccountId,
      { shouldDirty: true },
    );
  }

  async function save(values: PurchaseInvoiceInput, intent: PurchaseInvoiceIntent, afterSave: "view" | "new" = "view") {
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
    const result = await saveAnswer(savePurchaseInvoiceAction(
      businessId,
      invoiceId ?? null,
      { ...values, ...extras.payload() },
      intent,
      afterSave,
    ));
    if (result.fieldErrors || result.error) {
      draftRecovery.preserveDraft(values);
    }
    applyServerFieldErrors(setError, result.fieldErrors);
    const sectionError = sectionServerError(result.fieldErrors);
    if (sectionError) setServerError(sectionError);
    if (result.error) {
      setError("root.serverError", { message: result.error });
      setServerError(result.error);
    }
  }

  const cancelHref = invoiceId
    ? `/b/${businessId}/purchases/invoices/${invoiceId}`
    : `/b/${businessId}/purchases/invoices`;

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
      headerTitle="Purchase invoice details"
      header={
        <div className="grid gap-4 md:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="supplierId" required>Supplier</Label>
            <Controller
              control={control}
              name="supplierId"
              render={({ field }) => (
                <Combobox ref={field.ref}
                  id="supplierId"
                  ariaLabel="Supplier"
                  ariaInvalid={!!errors.supplierId} ariaDescribedBy={errors.supplierId ? fieldErrorId("supplierId") : undefined}
                  options={supplierOptions}
                  value={field.value ?? ""}
                  onValueChange={(next) => {
                    field.onChange(next);
                    setValue("purchaseOrderId", "");
                    if (documentStatus === "draft" && next) {
                      const supplier = supplierList.find((s) => s.id === next);
                      const code = supplier?.defaultCurrencyCode ?? currency;
                      if (code !== getValues("currencyCode")) {
                        setValue("currencyCode", code);
                        setValue("exchangeRateToBase", code === currency ? "1" : "");
                        setValue("exchangeRateDate", code === currency ? taxDate || invoiceDate : "");
                        setValue("exchangeRateSource", code === currency ? "Base" : "");
                      }
                      if (paymentTerms) setValue("dueDate", dueDateFor(invoiceDate || getBusinessTodayIso(), supplier, paymentTerms));
                    }
                  }}
                  placeholder="Choose a supplier…"
                  searchPlaceholder="Search supplier…"
                />
              )}
            />
            {errors.supplierId && (
              <p className="field-error">{errors.supplierId.message}</p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="supplierInvoiceNumber" required>Supplier invoice no.</Label>
            <Input
              id="supplierInvoiceNumber"
              {...register("supplierInvoiceNumber")}
              {...fieldErrorProps("supplierInvoiceNumber", errors.supplierInvoiceNumber)}
            />
            {errors.supplierInvoiceNumber && (
              <p className="field-error">{errors.supplierInvoiceNumber.message}</p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="purchaseOrderId">
              Purchase order
            </Label>
            <Controller
              control={control}
              name="purchaseOrderId"
              render={({ field }) => (
                <Combobox ref={field.ref}
                  id="purchaseOrderId"
                  ariaLabel="Purchase order"
                  options={orderOptions}
                  value={field.value ?? ""}
                  onValueChange={(next) => {
                    field.onChange(next);
                    const ord = orders.find((o) => o.id === next);
                    if (ord) {
                      if (!getValues("supplierId")) setValue("supplierId", ord.supplierId);
                      if (!getValues("reference")) setValue("reference", `PO ${ord.orderNumber}`);
                    }
                  }}
                  allowClear
                  clearLabel="No linked order"
                  placeholder="No linked order"
                  searchPlaceholder="Search purchase order…"
                />
              )}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="invoiceDate" required>Invoice date</Label>
            <Input
              id="invoiceDate"
              type="date"
              {...register("invoiceDate", {
                onChange: (event) => {
                  if (documentStatus === "draft" && paymentTerms && isDateOnly(event.target.value)) {
                    setValue("dueDate", dueDateFor(event.target.value, supplierList.find((s) => s.id === supplierId), paymentTerms));
                  }
                },
              })}
              {...fieldErrorProps("invoiceDate", errors.invoiceDate)}
            />
            <FieldError name="invoiceDate" message={errors.invoiceDate?.message} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="dueDate" required>Due date</Label>
            <Input
              id="dueDate"
              type="date"
              {...register("dueDate")}
              {...fieldErrorProps("dueDate", errors.dueDate)}
            />
            <FieldError name="dueDate" message={errors.dueDate?.message} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="projectId">
              Project
            </Label>
            <Controller
              control={control}
              name="projectId"
              render={({ field }) => (
                <Combobox ref={field.ref}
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

          <div className="space-y-1.5 md:col-span-2">
            <Label htmlFor="reference">
              Reference
            </Label>
            <Input id="reference" {...register("reference")} />
          </div>

          <FormRevealField control={control} setValue={setValue} names={["subject"]} label="Subject" className="md:col-span-3 self-end" contentClassName={FIELD_WIDTH.lg}>
            <Input id="subject" aria-label="Subject" {...register("subject")} {...fieldErrorProps("subject", errors.subject)} />
            <FieldError name="subject" message={errors.subject?.message} />
          </FormRevealField>

          {extras.headerFields}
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
              discountType: "none",
              discountValue: "0",
              expenseAccountId: defaultExpense,
              // The last line's code: what "Default tax" shows when the lines agree.
              taxCodeId: newLineTaxCodeId(getValues("lines"), globalTaxCodeId),
              projectId: "",
              ...custom,
            })
          }
          onRemove={remove}
          onDuplicate={duplicateLine}
          onMove={move}
          items={itemList}
          onItemSelect={selectItem}
          accounts={expenseAccounts}
          accountFieldName="expenseAccountId"
          accountAriaLabel="expense account"
          taxCodes={taxCodes}
          projects={projectList}
          currencyCode={currencyCode}
          minorUnit={minorUnit}
          itemRate={itemRate}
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
              relevantDate={taxDate || invoiceDate}
              disabled={documentStatus === "posted"}
              onChange={(field, value) => setValue(field, value)}
            />
            }
          />

        </>
      }
      bottomRight={
        <IsolatedDocumentTotals
          control={control}
          taxCodes={taxCodes}
          currencyCode={currencyCode}
          minorUnit={minorUnit}
          creditLabel="Supplier credit"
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

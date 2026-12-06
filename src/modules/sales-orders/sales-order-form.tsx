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
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { saveSalesOrderAction } from "./actions";
import { salesOrderInputSchema, type SalesOrderInput } from "./sales-order-input";
import type { SalesOrderStatus } from "./sales-order-service";
import { DocumentCurrencyFields, type DocumentCurrencyOption, type DocumentRateOption } from "@/modules/currency/document-currency-fields";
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
import { useFormDraftRecovery } from "@/hooks/use-form-draft-recovery";
import type { CustomFieldInputDefinition } from "@/modules/custom-fields/custom-field-inputs";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps, fieldErrorId, applyServerFieldErrors, focusFirstInvalidField } from "@/lib/form-errors";

type Option = { id: string; name: string; defaultCurrencyCode: string | null };
type TaxOption = { id: string; name: string; rateBasisPoints: number; vatCategory?: string | null };
type ProjectOption = { id: string; code: string; name: string; customerId?: string | null; customerIds?: string[] };
type ItemOption = { id: string; sku: string | null; name: string; salesPriceMinor: number | null };
type QuoteOption = { id: string; quoteNumber: string; customerId: string; date?: string };

export function SalesOrderForm({
  businessId,
  orderId,
  isPrefilled = false,
  status = "draft",
  customers,
  taxCodes,
  projects,
  items,
  quotes,
  currency,
  currencies,
  rates,
  initial,
  lineCustomFields = [],
  termsOptions = [],
}: {
  termsOptions?: TermsSectionOption[];
  businessId: string;
  orderId?: string;
  isPrefilled?: boolean;
  status?: SalesOrderStatus;
  customers: Option[];
  taxCodes: TaxOption[];
  projects: ProjectOption[];
  items: ItemOption[];
  quotes?: QuoteOption[];
  currency: string;
  currencies: DocumentCurrencyOption[];
  rates: DocumentRateOption[];
  initial: SalesOrderInput;
  lineCustomFields?: CustomFieldInputDefinition[];
}) {
  const router = useRouter();
  const [serverError, setServerError] = useState("");
  const [customerList, setCustomerList] = useState(customers);
  const [projectList, setProjectList] = useState(projects);
  const [itemList, setItemList] = useState(items);
  useEffect(() => { setCustomerList(customers); }, [customers]);
  useEffect(() => { setProjectList(projects); }, [projects]);
  useEffect(() => { setItemList(items); }, [items]);

  const [globalTaxCodeId, setGlobalTaxCodeId] = useState(() => initial.lines[0]?.taxCodeId || taxCodes.find((taxCode) => taxCode.rateBasisPoints === 500)?.id || taxCodes[0]?.id || "");
  const form = useForm<SalesOrderInput>({
    resolver: zodResolver(salesOrderInputSchema),
    // Validate on submit, then live as the user corrects fields. Blur validation
    // inserted error text that shifted the Save button mid-click.
    mode: "onSubmit",
    reValidateMode: "onChange",
    defaultValues: initial,
  });
  const { register, control, handleSubmit, reset, watch, setError, setValue, getValues, formState: { errors, isSubmitting, isDirty, isSubmitSuccessful } } = form;
  useUnsavedChanges(isDirty && !isSubmitSuccessful);
  const draftRecovery = useFormDraftRecovery({
    storageKey: `erp-draft:${businessId}:sales-order:new`,
    enabled: !orderId && !isPrefilled,
    watch,
    reset,
    isDirty,
    isSubmitSuccessful,
  });
  const { fields, append, remove, insert, move } = useFieldArray({ control, name: "lines" });
  const sectionSlots = useDocumentSectionSlots({ control, setValue, termsOptions });
  const colVis = useDocumentColumnVisibility({ lineTaxCodes: false, lines: initial.lines });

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

  const currencyCode = useWatch({ control, name: "currencyCode" }) || currency;
  const exchangeRateToBase = useWatch({ control, name: "exchangeRateToBase" }) || "";
  const exchangeRateDate = useWatch({ control, name: "exchangeRateDate" }) || "";
  const exchangeRateSource = useWatch({ control, name: "exchangeRateSource" }) || "";
  const orderDate = useWatch({ control, name: "date" }) || "";
  const customerId = useWatch({ control, name: "customerId" });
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
  const availableQuotes = useMemo(
    () => (quotes ?? []).filter((q) => !customerId || q.customerId === customerId),
    [quotes, customerId],
  );

  const customerOptions = useMemo<ComboboxOption[]>(
    () => customerList.map((c) => ({ value: c.id, label: c.name })),
    [customerList],
  );
  const quoteOptions = useMemo<ComboboxOption[]>(
    () => availableQuotes.map((q) => ({ value: q.id, label: q.quoteNumber, description: q.date })),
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

  function updateGlobalTax(newTaxId: string) {
    if (!newTaxId) return;
    setGlobalTaxCodeId(newTaxId);
    const currentLines = getValues("lines") ?? [];
    currentLines.forEach((_, i) => setValue(`lines.${i}.taxCodeId`, newTaxId, { shouldDirty: true, shouldTouch: true }));
  }

  function selectItem(index: number, itemId: string, sourceItems = itemList) {
    const item = sourceItems.find((i) => i.id === itemId);
    if (!item) {
      return;
    }
    setValue(`lines.${index}.description`, item.name, { shouldDirty: true, shouldTouch: true });
    if (item.salesPriceMinor != null) {
      setValue(`lines.${index}.unitPrice`, minorToCurrencyInput(item.salesPriceMinor, minorUnit), { shouldDirty: true, shouldTouch: true });
    }
  }

  async function save(values: SalesOrderInput, intent: "draft" | "issue") {
    setServerError("");
    draftRecovery.clearDraft();
    const result = await saveSalesOrderAction(businessId, orderId ?? null, values, intent);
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

  const cancelHref = orderId ? `/b/${businessId}/sales/orders/${orderId}` : `/b/${businessId}/sales/orders`;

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
      headerTitle="Order details"
      header={
        <div className="grid gap-4 md:grid-cols-3">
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
                  options={customerOptions}
                  value={field.value ?? ""}
                  onValueChange={(next) => {
                    field.onChange(next);
                    if (status === "draft" && next) {
                      const code = customerList.find((customer) => customer.id === next)?.defaultCurrencyCode ?? currency;
                      setValue("currencyCode", code);
                      setValue("exchangeRateToBase", code === currency ? "1" : "");
                      setValue("exchangeRateDate", code === currency ? orderDate : "");
                      setValue("exchangeRateSource", code === currency ? "Base" : "");
                    }
                  }}
                  placeholder="Choose a customer…"
                  searchPlaceholder="Search customer..."
                />
              )}
            />
            <FieldError name="customerId" message={errors.customerId?.message} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="salesQuoteId">Sales quote <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Controller
              control={control}
              name="salesQuoteId"
              render={({ field }) => (
                <Combobox ref={field.ref}
                  id="salesQuoteId"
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
            <Label htmlFor="date" required>Order date</Label>
            <Input id="date" type="date" {...register("date")} {...fieldErrorProps("date", errors.date)} />
            <FieldError name="date" message={errors.date?.message} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="expectedDate">Expected date <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Input id="expectedDate" type="date" {...register("expectedDate")} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="projectId">Project <span className="font-normal text-muted-foreground">(optional)</span></Label>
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
                  searchPlaceholder="Search project..."
                />
              )}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="reference">Reference <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Input id="reference" {...register("reference")} />
          </div>

          <div className="space-y-1.5 md:col-span-3">
            <Label htmlFor="subject">Subject <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Input id="subject" {...register("subject")} {...fieldErrorProps("subject", errors.subject)} />
            <FieldError name="subject" message={errors.subject?.message} />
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
              discountType: "none",
              discountValue: "0",
              taxCodeId: globalTaxCodeId,
              projectId: "",
              customFields: {},
              ...custom,
            })
          }
          onRemove={remove}
          onDuplicate={duplicateLine}
          onMoveUp={moveLineUp}
          onMoveDown={moveLineDown}
          items={itemList}
          onItemSelect={selectItem}
          accountAriaLabel="sales account"
          taxCodes={taxCodes}
          projects={availableProjects}
          lineCustomFields={lineCustomFields}
          currencyCode={currencyCode}
          minorUnit={minorUnit}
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
              relevantDate={orderDate}
              disabled={status === "active"}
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
          baseCurrencyCode={currency}
          baseMinorUnit={baseMinorUnit}
          exchangeRateToBase={exchangeRateToBase}
        />
      }
      afterBottom={sectionSlots.termsEditor}
      footer={
        <DocumentFormFooter onCancel={() => router.push(cancelHref)} status={status}>
          <DocumentSaveButton
            issued={status === "active"}
            issuedPermission="approve"
            isSubmitting={isSubmitting}
            onSaveDraft={handleSubmit((values) => save(values, "draft"), onInvalid)}
            onSaveChanges={handleSubmit((values) => save(values, "issue"), onInvalid)}
          />
        </DocumentFormFooter>
      }
    />
    </>
  );
}

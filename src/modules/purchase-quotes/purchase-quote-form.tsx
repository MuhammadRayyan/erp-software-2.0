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
import { savePurchaseQuoteAction } from "./actions";
import { purchaseQuoteInputSchema, type PurchaseQuoteInput } from "./purchase-quote-input";
import type { PurchaseQuoteStatus } from "./purchase-quote-service";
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
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { useFormDraftRecovery } from "@/hooks/use-form-draft-recovery";
import type { CustomFieldInputDefinition } from "@/modules/custom-fields/custom-field-inputs";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps, fieldErrorId, applyServerFieldErrors, focusFirstInvalidField } from "@/lib/form-errors";

type Option = { id: string; name: string; defaultCurrencyCode: string | null };
type TaxOption = { id: string; name: string; rateBasisPoints: number; vatCategory?: string | null };
type ProjectOption = { id: string; code: string; name: string };
type ItemOption = { id: string; sku: string | null; name: string; purchasePriceMinor: number | null };

export function PurchaseQuoteForm({
  businessId,
  quoteId,
  isPrefilled = false,
  status = "draft",
  suppliers,
  taxCodes,
  projects,
  items,
  currency,
  currencies,
  rates,
  initial,
  lineCustomFields = [],
  termsOptions = [],
}: {
  termsOptions?: TermsSectionOption[];
  businessId: string;
  quoteId?: string;
  isPrefilled?: boolean;
  status?: PurchaseQuoteStatus;
  suppliers: Option[];
  taxCodes: TaxOption[];
  projects: ProjectOption[];
  items: ItemOption[];
  currency: string;
  currencies: DocumentCurrencyOption[];
  rates: DocumentRateOption[];
  initial: PurchaseQuoteInput;
  lineCustomFields?: CustomFieldInputDefinition[];
}) {
  const router = useRouter();
  const [supplierList, setSupplierList] = useState(suppliers);
  useEffect(() => {
    setSupplierList(suppliers);
  }, [suppliers]);
  const [projectList, setProjectList] = useState(projects);
  useEffect(() => {
    setProjectList(projects);
  }, [projects]);
  const [itemList, setItemList] = useState(items);
  useEffect(() => {
    setItemList(items);
  }, [items]);
  const [serverError, setServerError] = useState("");
  const [globalTaxCodeId, setGlobalTaxCodeId] = useState(
    () => initial.lines[0]?.taxCodeId || taxCodes.find((taxCode) => taxCode.rateBasisPoints === 500)?.id || taxCodes[0]?.id || "",
  );

  const form = useForm<PurchaseQuoteInput>({
    resolver: zodResolver(purchaseQuoteInputSchema),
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
  useUnsavedChanges(isDirty && !isSubmitSuccessful);
  const draftRecovery = useFormDraftRecovery({
    storageKey: `erp-draft:${businessId}:purchase-quote:new`,
    enabled: !quoteId && !isPrefilled,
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
  const quoteDate = useWatch({ control, name: "date" }) || "";
  const minorUnit = currencies.find((entry) => entry.code === currencyCode)?.minorUnit ?? 2;
  const baseMinorUnit = currencies.find((entry) => entry.code === currency)?.minorUnit ?? 2;

  const supplierOptions = useMemo<ComboboxOption[]>(
    () => supplierList.map((s) => ({ value: s.id, label: s.name })),
    [supplierList],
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

  function selectItem(index: number, itemId: string) {
    const item = itemList.find((i) => i.id === itemId);
    if (!item) {
      return;
    }
    setValue(`lines.${index}.description`, item.name, { shouldDirty: true, shouldTouch: true });
    if (item.purchasePriceMinor != null) {
      setValue(
        `lines.${index}.unitPrice`,
        minorToCurrencyInput(item.purchasePriceMinor, minorUnit),
        { shouldDirty: true, shouldTouch: true },
      );
    }
  }

  async function save(values: PurchaseQuoteInput, intent: "draft" | "issue", afterSave: "view" | "new" = "view") {
    setServerError("");
    draftRecovery.clearDraft();
    const result = await savePurchaseQuoteAction(businessId, quoteId ?? null, values, intent, afterSave);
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
    if (!result.error && !result.fieldErrors) broadcastLiveRefresh();
  }

  const cancelHref = quoteId ? `/b/${businessId}/purchases/quotes/${quoteId}` : `/b/${businessId}/purchases/quotes`;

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
      headerTitle="Quote details"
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
                    if (status === "draft" && next) {
                      const code = supplierList.find((s) => s.id === next)?.defaultCurrencyCode ?? currency;
                      setValue("currencyCode", code);
                      setValue("exchangeRateToBase", code === currency ? "1" : "");
                      setValue("exchangeRateDate", code === currency ? quoteDate : "");
                      setValue("exchangeRateSource", code === currency ? "Base" : "");
                    }
                  }}
                  placeholder="Choose a supplier…"
                  searchPlaceholder="Search supplier..."
                />
              )}
            />
            <FieldError name="supplierId" message={errors.supplierId?.message} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="date" required>Quote date</Label>
            <Input id="date" type="date" {...register("date")} {...fieldErrorProps("date", errors.date)} />
            <FieldError name="date" message={errors.date?.message} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="expiryDate">
              Valid until <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Input id="expiryDate" type="date" {...register("expiryDate")} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="projectId">
              Project <span className="font-normal text-muted-foreground">(optional)</span>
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
                  searchPlaceholder="Search project..."
                />
              )}
            />
          </div>

          <div className="space-y-1.5 md:col-span-2">
            <Label htmlFor="reference">
              Supplier RFQ / Reference <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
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
          direction="purchases"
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
          accountAriaLabel="expense account"
          taxCodes={taxCodes}
          projects={projectList}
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
              relevantDate={quoteDate}
              disabled={status === "sent"}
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
            issued={status === "sent"}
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

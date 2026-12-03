"use client";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { LoaderCircle } from "lucide-react";
import { Controller, useFieldArray, useForm, useWatch } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { SplitActionButton } from "@/components/ui/split-action-button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { saveSalesQuoteAction } from "./actions";
import { salesQuoteInputSchema, type SalesQuoteInput } from "./quote-input";
import type { SalesQuoteStatus } from "./quote-service";
import { DocumentCurrencyFields, type DocumentCurrencyOption, type DocumentRateOption } from "@/modules/currency/document-currency-fields";
import { DocumentFormFooter } from "@/components/document-form-footer";
import {
  DocumentColumnToggles,
  DocumentLineTable,
  DocumentWorkspaceLayout,
  IsolatedDocumentTotals,
  useDocumentColumnVisibility,
} from "@/components/documents";
import { DraftRecoveryBanner } from "@/components/documents/draft-recovery-banner";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { useFormDraftRecovery } from "@/hooks/use-form-draft-recovery";
import { useActionPermission } from "@/components/permissions-provider";
import type { CustomFieldInputDefinition } from "@/modules/custom-fields/custom-field-inputs";
import { FieldError } from "@/components/ui/field-error";
import { AddSectionButton, ContentSectionCards, newTableSection, newTextSection } from "@/modules/document-sections/components/content-sections-editor";
import { TermsSectionsEditor } from "@/modules/document-sections/components/terms-sections-editor";
import type { TermsSectionOption } from "@/modules/document-sections/terms-options";
import { SECTION_LIMITS, type ContentSection, type DocumentTermsSection } from "@/modules/document-sections/sections";
import { toast } from "@/lib/toast";
import { fieldErrorProps, fieldErrorId, applyServerFieldErrors, focusFirstInvalidField } from "@/lib/form-errors";

type Option = { id: string; name: string; defaultCurrencyCode: string | null };
type TaxOption = { id: string; name: string; rateBasisPoints: number; vatCategory?: string | null };
type ProjectOption = { id: string; code: string; name: string; customerId?: string | null; customerIds?: string[] };
type ItemOption = { id: string; sku: string | null; name: string; salesPriceMinor: number | null };

function firstErrorMessage(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.message === "string") return record.message;
  for (const child of Object.values(record)) {
    const found = firstErrorMessage(child);
    if (found) return found;
  }
  return undefined;
}

function sectionErrorMessage(detail: unknown): string {
  const text = Array.isArray(detail) ? String(detail[0] ?? "") : typeof detail === "string" ? detail : "";
  return `A section or terms section can't be saved${text ? `: ${text}` : "."}`;
}

export function SalesQuoteForm({ businessId, quoteId, isPrefilled = false, status = "draft", customers, taxCodes, projects, items, currency, currencies, rates, initial, lineCustomFields = [], termsOptions = [] }: { businessId: string; quoteId?: string; isPrefilled?: boolean; status?: SalesQuoteStatus; customers: Option[]; taxCodes: TaxOption[]; projects: ProjectOption[]; items: ItemOption[]; currency: string; currencies: DocumentCurrencyOption[]; rates: DocumentRateOption[]; initial: SalesQuoteInput; lineCustomFields?: CustomFieldInputDefinition[]; termsOptions?: TermsSectionOption[] }) {
  const router = useRouter();
  const canApprove = useActionPermission("approve");
  const [serverError, setServerError] = useState("");
  const [customerList, setCustomerList] = useState(customers);
  const [projectList, setProjectList] = useState(projects);
  const [itemList, setItemList] = useState(items);
  useEffect(() => { setCustomerList(customers); }, [customers]);
  useEffect(() => { setProjectList(projects); }, [projects]);
  useEffect(() => { setItemList(items); }, [items]);


  const [globalTaxCodeId, setGlobalTaxCodeId] = useState(() => initial.lines[0]?.taxCodeId || taxCodes.find((taxCode) => taxCode.rateBasisPoints === 500)?.id || taxCodes[0]?.id || "");
  const form = useForm<SalesQuoteInput>({
    resolver: zodResolver(salesQuoteInputSchema),
    // Validate on submit, then live as the user corrects fields. Blur validation
    // inserted error text that shifted the Save button mid-click.
    mode: "onSubmit",
    reValidateMode: "onChange",
    defaultValues: initial,
  });
  const { register, control, handleSubmit, reset, watch, setError, setValue, getValues, formState: { errors, isSubmitting, isDirty, isSubmitSuccessful } } = form;
  useUnsavedChanges(isDirty && !isSubmitSuccessful);
  const draftRecovery = useFormDraftRecovery({
    storageKey: `erp-draft:${businessId}:sales-quote:new`,
    enabled: !quoteId && !isPrefilled,
    watch,
    reset,
    isDirty,
    isSubmitSuccessful,
  });
  const { fields, append, remove, insert, move } = useFieldArray({ control, name: "lines" });
  const contentSections = (useWatch({ control, name: "contentSections" }) ?? []) as ContentSection[];
  const termsSections = (useWatch({ control, name: "termsSections" }) ?? []) as DocumentTermsSection[];
  const [focusSectionId, setFocusSectionId] = useState<string | null>(null);
  const setContentSections = (next: ContentSection[]) => setValue("contentSections", next as SalesQuoteInput["contentSections"], { shouldDirty: true });
  const setTermsSections = (next: DocumentTermsSection[]) => setValue("termsSections", next as SalesQuoteInput["termsSections"], { shouldDirty: true });
  function addSection(kind: "table" | "text") {
    if (contentSections.length >= SECTION_LIMITS.sections) {
      toast.error(`A quote can have up to ${SECTION_LIMITS.sections} sections.`);
      return;
    }
    const section = kind === "table" ? newTableSection("above") : newTextSection("above");
    setFocusSectionId(section.id);
    // New sections land just above the line items.
    const firstBelow = contentSections.findIndex((entry) => entry.placement === "below");
    const next = [...contentSections];
    next.splice(firstBelow < 0 ? next.length : firstBelow, 0, section);
    setContentSections(next);
  }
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

  const customerOptions = useMemo<ComboboxOption[]>(
    () => customerList.map((c) => ({ value: c.id, label: c.name })),
    [customerList],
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

  async function save(values: SalesQuoteInput, intent: "draft" | "issue", afterSave: "view" | "new" | "email" = "view") {
    setServerError("");
    draftRecovery.clearDraft();
    const result = await saveSalesQuoteAction(businessId, quoteId ?? null, values, intent, afterSave);
    if (result.fieldErrors || result.error) {
      draftRecovery.preserveDraft(values);
    }
    if (result.fieldErrors) {
      applyServerFieldErrors(setError, result.fieldErrors);
      const sectionError = Object.entries(result.fieldErrors).find(([path]) => /^(contentSections|termsSections)/.test(path));
      if (sectionError && !result.error) setServerError(sectionErrorMessage(sectionError[1]));
    }
    if (result.error) {
      setError("root.serverError", { message: result.error });
      setServerError(result.error);
    }
    if (!result.error && !result.fieldErrors) broadcastLiveRefresh();
  }

  // Section fields have no inline error slot: say what is wrong above the form.
  function onInvalid(formErrors: Parameters<typeof focusFirstInvalidField>[0]) {
    const sectionError = (formErrors as Record<string, unknown>).contentSections ?? (formErrors as Record<string, unknown>).termsSections;
    if (sectionError) setServerError(sectionErrorMessage(firstErrorMessage(sectionError)));
    focusFirstInvalidField(formErrors);
  }

  const cancelHref = quoteId ? `/b/${businessId}/sales/quotes/${quoteId}` : `/b/${businessId}/sales/quotes`;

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
      headerBadge={
        !quoteId ? (
          <span className="text-xs text-muted-foreground font-medium bg-muted/60 px-2 py-0.5 rounded border border-border/50">
            Quote # Auto-allocated on save
          </span>
        ) : undefined
      }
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
                    if (status === "draft" && next) {
                      const code = customerList.find((customer) => customer.id === next)?.defaultCurrencyCode ?? currency;
                      setValue("currencyCode", code);
                      setValue("exchangeRateToBase", code === currency ? "1" : "");
                      setValue("exchangeRateDate", code === currency ? quoteDate : "");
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
            <Label htmlFor="date">Quote date</Label>
            <Input id="date" type="date" {...register("date")} {...fieldErrorProps("date", errors.date)} />
            <FieldError name="date" message={errors.date?.message} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="expectedDate">Valid until <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Input id="expectedDate" type="date" {...register("expectedDate")} />
          </div>

          <DocumentCurrencyFields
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

          <div className="space-y-1.5 md:col-span-2">
            <Label htmlFor="reference">Reference <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Input id="reference" {...register("reference")} />
          </div>
        </div>
      }
      beforeLines={
        <>
          <ContentSectionCards sections={contentSections} onChange={setContentSections} placement="above" focusId={focusSectionId} />
          <div className="flex">
            <AddSectionButton onAdd={addSection} />
          </div>
        </>
      }
      afterLines={<ContentSectionCards sections={contentSections} onChange={setContentSections} placement="below" focusId={focusSectionId} />}
      linesTitle="Line items"
      linesActions={
        <div className="flex items-center gap-2">
          <Label htmlFor="globalTax" className="text-sm font-medium whitespace-nowrap">Default Tax:</Label>
          <div className="w-44">
            <Combobox
              id="globalTax"
              options={taxOptions}
              value={globalTaxCodeId}
              onValueChange={updateGlobalTax}
              size="sm"
              placeholder="Default Tax"
              searchPlaceholder="Search tax..."
            />
          </div>
        </div>
      }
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
          taxCodes={taxCodes}
          projects={availableProjects}
          lineCustomFields={lineCustomFields}
          currencyCode={currencyCode}
          minorUnit={minorUnit}
          showTotalsSection={false}
          {...colVis.tableProps}
        />
      }
      bottomLeft={
        <>
          <DocumentColumnToggles
            {...colVis.togglesProps}
            control={control}
            showAmountsIncludeTaxToggle
            className="max-w-none"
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
      afterBottom={<TermsSectionsEditor options={termsOptions} value={termsSections} onChange={setTermsSections} />}
      footer={
        <DocumentFormFooter
          onCancel={() => router.push(cancelHref)}
          status={status}
          liveTotals={{
            control,
            taxCodes,
            currencyCode,
            minorUnit,
          }}
        >
          {status === "sent" ? (
            <Button permission={["save", "approve"]} type="button" disabled={isSubmitting} onClick={handleSubmit((values) => save(values, "issue"), onInvalid)}>
              {isSubmitting && <LoaderCircle className="size-4 animate-spin" />} Save changes
            </Button>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button press permission={"save"} variant={canApprove ? "secondary" : "primary"} type="button" disabled={isSubmitting} onClick={handleSubmit((values) => save(values, "draft"), onInvalid)}>
                {isSubmitting && <LoaderCircle className="size-4 animate-spin" />} {quoteId ? "Save Draft" : "Save Draft Quote"}
              </Button>
              {canApprove && (
                !quoteId ? (
                  <SplitActionButton
                    label="Save & Issue"
                    permission={["save", "approve"]}
                    loading={isSubmitting}
                    onPrimaryClick={handleSubmit((values) => save(values, "issue", "view"), onInvalid)}
                    options={[
                      {
                        label: "Save, Issue & New",
                        description: "Issue this quote and create another right away",
                        onSelect: handleSubmit((values) => save(values, "issue", "new"), onInvalid),
                      },
                      {
                        label: "Save, Issue & Email",
                        description: "Issue and open the email composer",
                        onSelect: handleSubmit((values) => save(values, "issue", "email"), onInvalid),
                      },
                    ]}
                  />
                ) : (
                  <Button permission={["save", "approve"]} type="button" disabled={isSubmitting} onClick={handleSubmit((values) => save(values, "issue"), onInvalid)}>
                    {isSubmitting && <LoaderCircle className="size-4 animate-spin" />} Save &amp; Issue
                  </Button>
                )
              )}
            </div>
          )}
        </DocumentFormFooter>
      }
    />
    </>
  );
}

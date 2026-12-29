"use client";

import { partyOptions } from "@/components/documents/party-options";
import { saveAnswer } from "@/lib/action-result";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useFieldArray, useWatch, type Control, type UseFormRegister, type UseFormSetValue } from "react-hook-form";
import { useSaveForm } from "@/hooks/use-save-form";
import { DraftRecoveryBanner } from "@/components/documents/draft-recovery-banner";
import { useFormDraftRecovery } from "@/hooks/use-form-draft-recovery";
import type { z } from "zod";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FieldError } from "@/components/ui/field-error";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { FormRevealField } from "@/components/ui/reveal-field";
import { InfoTip } from "@/components/ui/info-tip";
import { AskApprover } from "@/components/documents/ask-approver";
import { DocumentFormFooter, DocumentSaveButton } from "@/components/document-form-footer";
import {
  DocumentLineTable,
  DocumentPricingOptions,
  DocumentWorkspaceLayout,
  IsolatedDocumentTotals,
  LineColumnsMenu,
  useDocumentColumnVisibility,
} from "@/components/documents";
import { useDefaultTaxCode } from "@/modules/tax/use-default-tax-code";
import type { TaxDefaults } from "@/modules/tax/default-tax-code";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { useDocumentFormExtras } from "@/modules/documents/use-document-form-extras";
import type { DocumentFormExtras } from "@/modules/documents/document-extras-input";
import type { CustomFieldInputDefinition } from "@/modules/custom-fields/custom-field-inputs";
import { applyServerFieldErrors, fieldErrorId, fieldErrorProps, focusFirstInvalidField, refuseSave } from "@/lib/form-errors";
import { documentDiscountError, newLineTaxCodeId, useDocumentTotals } from "@/components/documents/document-calculations";
import { formatMoney, getCurrencyMinorUnit } from "@/core/format";
import { reachesApprovalLimit } from "@/modules/approvals/approval-constants";
import { convertToBase } from "@/modules/currency/conversion";
import { sectionFormError, sectionServerError, useDocumentSectionSlots } from "@/modules/document-sections/components/document-section-slots";
import type { TermsSectionOption } from "@/modules/document-sections/terms-options";

export type NoteDocumentProject = {
  id: string;
  code: string;
  name: string;
  customerId?: string | null;
  customerIds?: string[];
  supplierId?: string | null;
};

/**
 * What differs between the sales credit note and purchase debit note forms.
 * Everything else — header layout, line table, pricing options, totals,
 * sections and saving — is shared.
 */
export type NoteDocumentFormConfig = {
  /** List path inside the business, e.g. "/sales/credit-notes". */
  basePath: string;
  headerTitle: string;
  party: {
    field: "customerId" | "supplierId";
    label: string;
    placeholder: string;
    searchPlaceholder: string;
  };
  /** The invoice or bill the note applies to. */
  invoice: {
    field: "sourceInvoiceId" | "purchaseInvoiceId";
    label: string;
    required: boolean;
    /** Set when the note can stand alone (no invoice). */
    clearLabel?: string;
    placeholder: string;
    searchPlaceholder: string;
    emptyText: string;
    noPartyText: string;
    /** Badge after the open balance, e.g. "creditable". */
    balanceWord: string;
    maximumLabel: string;
    maximumInfo: string;
  };
  dateLabel: string;
  /** Debit notes take a separate tax date. */
  showTaxDate: boolean;
  /** "header" puts Reference among the header fields; "bottom" under the pricing options. */
  referencePlacement: "header" | "bottom";
  /** Which projects can be picked for the chosen party. */
  projectMatchesParty: (project: NoteDocumentProject, partyId: string) => boolean;
  linesTitle: string;
  account: {
    field: "salesAccountId" | "expenseAccountId";
    columnLabel?: string;
    ariaLabel: string;
  };
};

export type NoteDocumentInvoice = {
  id: string;
  invoiceNumber: string;
  /** Customer or supplier of the invoice. */
  partyId: string;
  balanceMinor: number;
  currencyCode: string;
  minorUnit: number;
  exchangeRateToBase: string;
  exchangeRateDate: string;
  exchangeRateSource: string;
};

type Option = { id: string; name: string; isActive?: boolean; countryCode?: string | null; trn?: string | null };
type TaxOption = { id: string; name: string; rateBasisPoints: number; vatCategory?: string | null };

/** Says who to ask as soon as the total reaches the limit, on its own so that typing doesn't redraw the form. */
function AskApproverFromLimit({ limit, control, taxCodes, minorUnit, baseMinorUnit, exchangeRateToBase }: {
  limit: number;
  control: Control<any>;
  taxCodes: TaxOption[];
  minorUnit: number;
  baseMinorUnit: number;
  exchangeRateToBase: string;
}) {
  const { totalMinor } = useDocumentTotals({ control, taxCodes, minorUnit });
  let baseTotalMinor: number | null = null;
  try {
    baseTotalMinor = convertToBase(totalMinor, minorUnit, baseMinorUnit, exchangeRateToBase);
  } catch {
    // An amount or rate still being typed.
  }
  return reachesApprovalLimit(limit, baseTotalMinor) ? <AskApprover /> : null;
}

export function NoteDocumentForm({
  config,
  schema,
  businessId,
  noteId,
  documentStatus = "draft",
  parties,
  invoices,
  accounts,
  taxCodes,
  taxDefaults,
  projects,
  currency,
  approvalLimit,
  initial,
  termsOptions = [],
  extraBottomFields,
  formExtras,
  lineCustomFields = [],
  onSave,
}: {
  config: NoteDocumentFormConfig;
  schema: z.ZodType<any, any, any>;
  businessId: string;
  noteId?: string;
  documentStatus?: string;
  parties: Option[];
  invoices: NoteDocumentInvoice[];
  accounts: Option[];
  taxCodes: TaxOption[];
  /** New notes only: the default tax follows the date and the supplier. */
  taxDefaults?: TaxDefaults;
  projects: NoteDocumentProject[];
  currency: string;
  /** From which amount in the base currency this person can't post the note (`approvalLimit` of its invoices' rule). */
  approvalLimit: number | null;
  initial: any;
  termsOptions?: TermsSectionOption[];
  /** Extra fields after Reference in the bottom section (credit notes: reason and e-invoice reason code). */
  extraBottomFields?: (form: { register: UseFormRegister<any>; control: Control<any>; setValue: UseFormSetValue<any> }) => ReactNode;
  /** PDF template choices and header custom fields (getDocumentFormExtras). */
  formExtras?: DocumentFormExtras;
  lineCustomFields?: CustomFieldInputDefinition[];
  onSave: (values: any, intent: "draft" | "post") => Promise<{ error?: string; fieldErrors?: Record<string, string[]> }>;
}) {
  const router = useRouter();
  const partyField = config.party.field;
  const invoiceField = config.invoice.field;
  const [partyList, setPartyList] = useState(parties);
  useEffect(() => {
    setPartyList(parties);
  }, [parties]);
  const [projectList, setProjectList] = useState(projects);
  useEffect(() => {
    setProjectList(projects);
  }, [projects]);
  const [serverError, setServerError] = useState("");
  // The code last chosen in "Default tax": a new line takes it only when no line has a code.
  const [globalTaxCodeId, setGlobalTaxCodeId] = useState(
    () => initial.lines[0]?.taxCodeId || "",
  );
  const form = useSaveForm<any>({
    resolver: zodResolver(schema),
    defaultValues: initial,
  });
  const {
    register,
    control,
    handleSubmit,
    setError,
    setValue,
    getValues,
    formState: { errors, isSubmitting, isDirty, isSubmitSuccessful },
  } = form;
  const extras = useDocumentFormExtras(formExtras);
  useUnsavedChanges((isDirty || extras.dirty) && !isSubmitSuccessful);
  // A new note opened from an invoice starts fresh; an empty new note keeps a recoverable draft.
  const draftRecovery = useFormDraftRecovery({
    storageKey: `erp-draft:${businessId}:${config.basePath}:new`,
    enabled: !noteId && !initial[invoiceField] && !initial[partyField],
    watch: form.watch,
    reset: form.reset,
    isDirty,
    isSubmitSuccessful,
  });
  const { fields, append, remove, insert, move } = useFieldArray({ control, name: "lines" });
  const sectionSlots = useDocumentSectionSlots({ control, setValue, getValues, termsOptions });
  const colVis = useDocumentColumnVisibility({ lineTaxCodes: true, lines: initial.lines });

  function duplicateLine(index: number) {
    const currentLine = getValues(`lines.${index}`);
    insert(index + 1, { ...currentLine });
  }

  const partyId: string = useWatch({ control, name: partyField });
  const invoiceId: string = useWatch({ control, name: invoiceField });
  const eligibleInvoices = useMemo(
    () => invoices.filter((invoice) => invoice.partyId === partyId),
    [partyId, invoices],
  );
  const { projectMatchesParty } = config;
  const eligibleProjects = useMemo(
    () => projectList.filter((project) => projectMatchesParty(project, partyId)),
    [partyId, projectList, projectMatchesParty],
  );
  const selected = invoices.find((invoice) => invoice.id === invoiceId);
  const currencyCode =
    useWatch({ control, name: "currencyCode" }) ||
    selected?.currencyCode ||
    currency;
  const exchangeRateToBase =
    useWatch({ control, name: "exchangeRateToBase" }) ||
    selected?.exchangeRateToBase ||
    "1";
  const exchangeRateSource =
    useWatch({ control, name: "exchangeRateSource" }) ||
    selected?.exchangeRateSource ||
    "Base";
  const minorUnit = selected?.minorUnit ?? getCurrencyMinorUnit(currencyCode);
  const defaultAccount = accounts[0]?.id ?? "";

  const partyChoices = useMemo(() => partyOptions(partyList), [partyList]);
  const invoiceOptions = useMemo<ComboboxOption[]>(
    () =>
      eligibleInvoices.map((invoice) => ({
        value: invoice.id,
        label: invoice.invoiceNumber,
        badge: `${formatMoney(invoice.balanceMinor, invoice.currencyCode, invoice.minorUnit)} ${config.invoice.balanceWord}`,
      })),
    [eligibleInvoices, config.invoice.balanceWord],
  );
  const projectOptions = useMemo<ComboboxOption[]>(
    () => eligibleProjects.map((p) => ({ value: p.id, label: `${p.code} — ${p.name}`, keywords: [p.code, p.name] })),
    [eligibleProjects],
  );
  const taxOptions = useMemo<ComboboxOption[]>(
    () => taxCodes.map((t) => ({ value: t.id, label: t.name })),
    [taxCodes],
  );

  function updateGlobalTax(newTaxId: string) {
    if (!newTaxId) return;
    setGlobalTaxCodeId(newTaxId);
    const currentLines: unknown[] = getValues("lines") ?? [];
    currentLines.forEach((_, i) => setValue(`lines.${i}.taxCodeId`, newTaxId, { shouldDirty: true, shouldTouch: true }));
  }

  const noteDate: string = useWatch({ control, name: "date" }) || "";
  useDefaultTaxCode({
    // A note made from an invoice keeps the invoice's codes.
    defaults: invoiceId ? undefined : taxDefaults,
    date: noteDate,
    party: partyList.find((party) => party.id === partyId),
    lineCodes: () => (getValues("lines") ?? []).map((line: { taxCodeId?: string }) => line.taxCodeId ?? ""),
    apply: updateGlobalTax,
  });

  async function save(values: any, intent: "draft" | "post") {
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
    applyServerFieldErrors(setError, result.fieldErrors);
    const sectionError = sectionServerError(result.fieldErrors);
    const message = result.error ?? sectionError;
    if (message) refuseSave(setError, setServerError, message);
  }

  const listHref = `/b/${businessId}${config.basePath}`;
  const cancelHref = noteId ? `${listHref}/${noteId}` : listHref;

  // Sections have no inline error slot: say what is wrong above the form.
  function onInvalid(formErrors: Parameters<typeof focusFirstInvalidField>[0]) {
    const sectionError = sectionFormError(formErrors as Record<string, unknown>);
    if (sectionError) setServerError(sectionError);
    focusFirstInvalidField(formErrors);
  }

  const partyError = errors[partyField];
  const invoiceError = errors[invoiceField];
  const referenceField = (
    <FormRevealField className="col-span-full" control={control} setValue={setValue} names={["reference"]} label="Reference" contentClassName={FIELD_WIDTH.md}>
      <Input id="reference" aria-label="Reference" {...register("reference")} {...fieldErrorProps("reference", errors.reference)} />
      <FieldError name="reference" message={errors.reference?.message as string | undefined} />
    </FormRevealField>
  );

  return (
    <>
    <DocumentWorkspaceLayout
      serverError={serverError}
      banner={
        <DraftRecoveryBanner
          hasDraft={draftRecovery.hasDraft}
          savedAt={draftRecovery.savedAt}
          onRestore={draftRecovery.restoreDraft}
          onDiscard={draftRecovery.discardDraft}
        />
      }
      headerTitle={config.headerTitle}
      header={
        <div className="grid gap-4 md:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor={partyField} required>{config.party.label}</Label>
            <Controller
              control={control}
              name={partyField}
              render={({ field }) => (
                <Combobox ref={field.ref}
                  id={partyField}
                  ariaLabel={config.party.label}
                  ariaInvalid={!!partyError} ariaDescribedBy={partyError ? fieldErrorId(partyField) : undefined}
                  options={partyChoices}
                  value={field.value ?? ""}
                  onValueChange={(next) => {
                    field.onChange(next);
                    setValue(invoiceField, "");
                    setValue("currencyCode", currency);
                    setValue("exchangeRateToBase", "1");
                    setValue("exchangeRateDate", getValues("date"));
                    setValue("exchangeRateSource", "Base");
                  }}
                  placeholder={config.party.placeholder}
                  searchPlaceholder={config.party.searchPlaceholder}
                />
              )}
            />
            {partyError && (
              <p className="field-error">{String(partyError.message ?? "")}</p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={invoiceField} required={config.invoice.required}>{config.invoice.label}</Label>
            <Controller
              control={control}
              name={invoiceField}
              render={({ field }) => (
                <Combobox ref={field.ref}
                  id={invoiceField}
                  ariaLabel={config.invoice.label}
                  ariaInvalid={!!invoiceError} ariaDescribedBy={invoiceError ? fieldErrorId(invoiceField) : undefined}
                  options={invoiceOptions}
                  value={field.value ?? ""}
                  onValueChange={(next) => {
                    field.onChange(next);
                    const invoice = invoices.find((entry) => entry.id === next);
                    if (!invoice) {
                      setValue("currencyCode", currency);
                      setValue("exchangeRateToBase", "1");
                      setValue("exchangeRateDate", getValues("date"));
                      setValue("exchangeRateSource", "Base");
                      return;
                    }
                    setValue("currencyCode", invoice.currencyCode);
                    setValue("exchangeRateToBase", invoice.exchangeRateToBase);
                    setValue("exchangeRateDate", invoice.exchangeRateDate);
                    setValue(
                      "exchangeRateSource",
                      invoice.exchangeRateSource as "Base" | "Manual" | "CBUAE",
                    );
                  }}
                  allowClear={config.invoice.clearLabel ? true : undefined}
                  clearLabel={config.invoice.clearLabel}
                  placeholder={config.invoice.placeholder}
                  searchPlaceholder={config.invoice.searchPlaceholder}
                  emptyText={partyId ? config.invoice.emptyText : config.invoice.noPartyText}
                />
              )}
            />
            {selected && (
              <p className="text-xs text-muted-foreground">
                {config.invoice.maximumLabel} {formatMoney(selected.balanceMinor, selected.currencyCode, selected.minorUnit)}.{" "}
                <InfoTip label="About the maximum">{config.invoice.maximumInfo}</InfoTip>
              </p>
            )}
            {invoiceError && (
              <p className="field-error">{String(invoiceError.message ?? "")}</p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="date" required>{config.dateLabel}</Label>
            <Input
              id="date"
              type="date"
              {...register("date")}
              {...fieldErrorProps("date", errors.date)}
            />
            <FieldError name="date" message={errors.date?.message as string | undefined} />
          </div>

          {config.showTaxDate && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5">
                <Label htmlFor="taxDate">Tax date</Label>
                <InfoTip label="About tax date">The date the VAT is reported. Leave empty to use the document date.</InfoTip>
              </div>
              <Input
                id="taxDate"
                type="date"
                {...register("taxDate")}
                {...fieldErrorProps("taxDate", errors.taxDate)}
              />
              <FieldError name="taxDate" message={errors.taxDate?.message as string | undefined} />
            </div>
          )}

          <FormRevealField className="col-span-full" control={control} setValue={setValue} names={["projectId"]} label="Project" contentClassName={FIELD_WIDTH.md}>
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
          </FormRevealField>

          {config.referencePlacement === "header" && referenceField}

          {extras.headerFields}

          {currencyCode !== currency && (
            <div className="md:col-span-3">
              <span className="inline-flex items-center rounded-md border border-border bg-surface-muted/50 px-2.5 py-1 text-xs font-medium text-muted-foreground">
                Foreign currency: {currencyCode} (1 {currencyCode} = {exchangeRateToBase} {currency} · {exchangeRateSource})
              </span>
            </div>
          )}
        </div>
      }
      beforeLines={sectionSlots.beforeLines}
      afterLines={sectionSlots.afterLines}
      linesTitle={config.linesTitle}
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
              description: "",
              quantity: "1",
              unitPrice: "0.00",
              discountType: "none",
              discountValue: "0",
              [config.account.field]: defaultAccount,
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
          accounts={accounts}
          accountFieldName={config.account.field}
          accountColumnLabel={config.account.columnLabel}
          accountAriaLabel={config.account.ariaLabel}
          accountPlaceholder="Choose an account…"
          taxCodes={taxCodes}
          projects={eligibleProjects}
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
          {config.referencePlacement === "bottom" && (
            <div className="form-section grid gap-4 sm:grid-cols-2">
              {referenceField}
              {extraBottomFields?.({ register, control, setValue })}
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
        />
      }
      afterBottom={sectionSlots.termsEditor}
      footer={
        <DocumentFormFooter onCancel={() => router.push(cancelHref)} status={documentStatus}>
          {approvalLimit !== null && documentStatus === "draft" && (
            <AskApproverFromLimit limit={approvalLimit} control={control} taxCodes={taxCodes} minorUnit={minorUnit} baseMinorUnit={getCurrencyMinorUnit(currency)} exchangeRateToBase={exchangeRateToBase} />
          )}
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

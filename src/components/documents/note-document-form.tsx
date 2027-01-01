"use client";

import { NoneYet } from "@/components/none-yet";
import { Held, holds } from "@/components/documents/held-fields";
import type { EditLock } from "@/modules/documents/engine/invoice-edit-lock";
import type { DocumentLink } from "@/lib/document-links";
import { OtherTaxDate } from "@/components/documents/other-tax-date";
import { partyOptions } from "@/components/documents/party-options";
import { saveAnswer } from "@/lib/action-result";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { startNoteFromInvoiceAction } from "@/modules/documents/note-start-actions";
import type { NoteFormStart } from "@/modules/documents/note-start-service";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useFieldArray, useWatch, type Control, type FieldErrors, type UseFormRegister, type UseFormSetValue } from "react-hook-form";
import { usePartyDocuments } from "@/hooks/use-party-documents";
import { useSaveForm } from "@/hooks/use-save-form";
import { UnfinishedBanner } from "@/components/unfinished-banner";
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
import { useDocumentFormExtras } from "@/modules/documents/use-document-form-extras";
import type { DocumentFormExtras } from "@/modules/documents/document-extras-input";
import type { CustomFieldInputDefinition } from "@/modules/custom-fields/custom-field-inputs";
import { applyServerFieldErrors, fieldErrorId, fieldErrorProps, focusFirstInvalidField, refuseSave } from "@/lib/form-errors";
import { documentDiscountError, newLineTaxCodeId, useDocumentTotals } from "@/components/documents/document-calculations";
import { formatMoney, getCurrencyMinorUnit } from "@/core/format";
import { reachesApprovalLimit } from "@/modules/approvals/approval-constants";
import { projectOptions, projectsForCustomer } from "@/modules/projects/project-options";
import { convertToBase } from "@/modules/currency/conversion";
import { sectionFormError, sectionServerError, useDocumentSectionSlots } from "@/modules/document-sections/components/document-section-slots";
import type { TermsSectionOption } from "@/modules/document-sections/terms-options";

export type NoteDocumentProject = {
  id: string;
  code: string;
  name: string;
  customerId?: string | null;
  customerIds?: string[];
  customerName?: string | null;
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
    /** Whose invoices these are, for reading one that is chosen. */
    side: "sales" | "purchases";
    /** Badge after the open balance, e.g. "creditable". */
    balanceWord: string;
    maximumLabel: string;
    maximumInfo: string;
  };
  dateLabel: string;
  /** Debit notes take a separate tax date. */
  showTaxDate: boolean;
  /** "header": a field of its own among the header fields; "bottom": behind its name, under the pricing options. */
  reference: { placement: "header" | "bottom"; label: string };
  /** The customer's projects are listed first. */
  customerProjectsFirst?: boolean;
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
  /** The supplier's own number of it. */
  otherNumber?: string | null;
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

const withTaken = <T extends { id: string }>(options: T[], taken: readonly { id: string }[]) => [...options, ...(taken as T[]).filter((entry) => !options.some((option) => option.id === entry.id))];

/** The lines as somebody typed them; an empty line says nothing. The tax code is left out: it follows "Default tax". */
const linesText = (lines: any[] | undefined, account: string) =>
  JSON.stringify((lines ?? []).filter((line) => line?.description?.trim() || Number(line?.unitPrice) !== 0)
    .map((line) => [line.description, String(line.quantity), Number(line.unitPrice), line.discountType || "none", String(line.discountValue || "0"), line[account] ?? "", line.projectId || ""]));

export function NoteDocumentForm({
  config,
  schema,
  businessId,
  noteId,
  documentStatus = "draft",
  parties,
  invoices: startInvoices,
  readInvoices,
  accounts: allAccounts,
  defaultSalesAccountId,
  taxCodes: allTaxCodes,
  taxDefaults,
  projects,
  currency,
  approvalLimit,
  initial,
  termsOptions = [],
  extraHeaderFields,
  extraBottomFields,
  formExtras,
  lineCustomFields = [],
  held,
  onSave,
}: {
  /** What can't be changed on a posted note (`noteEditLock`): those fields are grey. */
  held?: EditLock["held"];
  config: NoteDocumentFormConfig;
  schema: z.ZodType<any, any, any>;
  businessId: string;
  noteId?: string;
  documentStatus?: string;
  parties: Option[];
  /** Those of the party it starts with. */
  invoices: NoteDocumentInvoice[];
  /** Reads another one's when it is chosen. */
  readInvoices: (partyId: string) => Promise<{ invoices?: NoteDocumentInvoice[]; error?: string }>;
  accounts: Option[];
  /** Credit notes: what a new line posts to; the Account column shows only when a line differs. */
  defaultSalesAccountId?: string;
  taxCodes: TaxOption[];
  /** New notes only: the default tax follows the date and the supplier. */
  taxDefaults?: TaxDefaults;
  projects: NoteDocumentProject[];
  currency: string;
  /** From which amount in the base currency this person can't post the note (`approvalLimit` of its invoices' rule). */
  approvalLimit: number | null;
  initial: any;
  termsOptions?: TermsSectionOption[];
  /** Fields of its own under the date (credit notes: the reason). */
  extraHeaderFields?: (form: { register: UseFormRegister<any>; control: Control<any>; errors: FieldErrors<any> }) => ReactNode;
  /** Extra fields after Reference in the bottom section (credit notes: the emirate). */
  extraBottomFields?: (form: { register: UseFormRegister<any>; control: Control<any>; setValue: UseFormSetValue<any> }) => ReactNode;
  /** PDF template choices and header custom fields (getDocumentFormExtras). */
  formExtras?: DocumentFormExtras;
  lineCustomFields?: CustomFieldInputDefinition[];
  onSave: (values: any, intent: "draft" | "post") => Promise<{ error?: string; fieldErrors?: Record<string, string[]>; links?: DocumentLink[] }>;
}) {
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
  const [errorLinks, setErrorLinks] = useState<readonly DocumentLink[]>();
  // What an invoice chosen here uses, though it was made inactive since.
  const [taken, setTaken] = useState<Pick<NoteFormStart, "accounts" | "taxCodes" | "projects">>({ accounts: [], taxCodes: [], projects: [] });
  const accounts = useMemo(() => withTaken(allAccounts, taken.accounts), [allAccounts, taken.accounts]);
  const taxCodes = useMemo(() => withTaken(allTaxCodes, taken.taxCodes), [allTaxCodes, taken.taxCodes]);
  const confirm = useConfirmDialog();
  // The code last chosen in "Default tax": a new line takes it only when no line has a code.
  const [globalTaxCodeId, setGlobalTaxCodeId] = useState(
    () => initial.lines[0]?.taxCodeId || "",
  );
  const extras = useDocumentFormExtras(formExtras);
  const form = useSaveForm<any>({
    resolver: zodResolver(schema),
    defaultValues: initial,
  }, { beside: extras.beside });
  const {
    register,
    control,
    handleSubmit,
    setError,
    setValue,
    getValues,
    formState: { errors, isSubmitting },
  } = form;
  const { fields, append, remove, insert, move, replace } = useFieldArray({ control, name: "lines" });
  const sectionSlots = useDocumentSectionSlots({ control, setValue, getValues, termsOptions });
  const colVis = useDocumentColumnVisibility({ lineTaxCodes: true, defaultSalesAccountId, lines: initial.lines });

  function duplicateLine(index: number) {
    const currentLine = getValues(`lines.${index}`);
    insert(index + 1, { ...currentLine });
  }

  const partyId: string = useWatch({ control, name: partyField });
  const invoiceId: string = useWatch({ control, name: invoiceField });
  const theirs = usePartyDocuments(partyId, { partyId: initial[partyField] ?? "", rows: startInvoices }, async (id) => {
    const { invoices: rows, error } = await readInvoices(id);
    return { rows, error };
  });
  const invoices = theirs.rows;
  const eligibleInvoices = useMemo(
    () => invoices.filter((invoice) => invoice.partyId === partyId),
    [partyId, invoices],
  );
  const { customerProjectsFirst } = config;
  const eligibleProjects = useMemo(
    () => projectsForCustomer(withTaken(projectList, taken.projects), customerProjectsFirst ? partyId : null),
    [partyId, projectList, customerProjectsFirst, taken.projects],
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
  const defaultAccount = defaultSalesAccountId ?? accounts[0]?.id ?? "";

  const partyChoices = useMemo(() => partyOptions(partyList), [partyList]);
  const invoiceOptions = useMemo<ComboboxOption[]>(
    () =>
      eligibleInvoices.map((invoice) => ({
        value: invoice.id,
        label: invoice.invoiceNumber,
        ...(invoice.otherNumber ? { description: invoice.otherNumber, keywords: [invoice.otherNumber] } : {}),
        badge: `${formatMoney(invoice.balanceMinor, invoice.currencyCode, invoice.minorUnit)} ${config.invoice.balanceWord}`,
      })),
    [eligibleInvoices, config.invoice.balanceWord],
  );
  const projectChoices = useMemo(() => projectOptions(eligibleProjects), [eligibleProjects]);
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

  // The lines an invoice brought, or none: as long as they are what the form shows, choosing another invoice replaces them unasked.
  const broughtLines = useRef(noteId ? null : linesText(initial.lines, config.account.field));
  const untouched = () => [broughtLines.current, linesText([], config.account.field)].includes(linesText(getValues("lines"), config.account.field));
  const chosen = useRef<string>(initial[invoiceField] ?? "");
  // Reference and project that came with the invoice go with it, unless somebody typed another.
  const broughtHead = useRef<Record<"reference" | "projectId", string>>({ reference: !noteId && initial[invoiceField] ? initial.reference : "", projectId: !noteId && initial[invoiceField] ? initial.projectId : "" });

  function bringHead(field: "reference" | "projectId", value: string) {
    const typed = getValues(field) ?? "";
    if (typed && typed !== broughtHead.current[field]) return;
    broughtHead.current[field] = value;
    if (typed !== value) setValue(field, value, { shouldDirty: true });
  }

  function emptyLine() {
    return {
      description: "", quantity: "1", unitPrice: "0.00", discountType: "none", discountValue: "0", [config.account.field]: defaultAccount,
      taxCodeId: newLineTaxCodeId(getValues("lines"), globalTaxCodeId), projectId: "", customFields: {},
    };
  }

  /** Lines that belonged to an invoice which is no longer chosen go with it. */
  function leaveInvoice() {
    chosen.current = "";
    if (broughtLines.current !== linesText([], config.account.field) && untouched()) {
      replace([emptyLine()]);
      setValue("documentDiscountType", "none");
      setValue("documentDiscountValue", "");
      broughtLines.current = linesText([], config.account.field);
    }
    setValue("knownAmounts", []);
    bringHead("reference", "");
    bringHead("projectId", "");
  }

  /** Everything that is left of the chosen invoice: lines, VAT setting, discount, project and reference. Typed lines are only replaced when somebody says so. */
  async function takeInvoice(id: string, number: string) {
    chosen.current = id;
    const { start, error } = await saveAnswer(startNoteFromInvoiceAction(businessId, config.invoice.side, id));
    // Another one was chosen meanwhile.
    if (chosen.current !== id) return;
    if (error) return setServerError(error);
    if (!start) return;
    setTaken({ accounts: start.accounts, taxCodes: start.taxCodes, projects: start.projects });
    setValue("knownAmounts", start.knownAmounts);
    bringHead("reference", start.reference);
    bringHead("projectId", start.projectId);
    extras.bring(start.customFields);
    const take = () => {
      replace(start.lines);
      setValue("amountsIncludeTax", start.amountsIncludeTax, { shouldDirty: true });
      setValue("documentDiscountType", start.documentDiscountType, { shouldDirty: true });
      setValue("documentDiscountValue", start.documentDiscountValue, { shouldDirty: true });
      if (config.invoice.side === "sales") setValue("supplyEmirate", start.supplyEmirate);
      setGlobalTaxCodeId(start.lines[0]?.taxCodeId || globalTaxCodeId);
      broughtLines.current = linesText(start.lines, config.account.field);
    };
    if (untouched()) return take();
    confirm.ask({ title: `Take the lines of ${number}?`, description: "They replace the ones on this note.", confirmLabel: "Replace lines", cancelLabel: "Keep mine", tone: "primary", onConfirm: take });
  }

  const noteDate: string = useWatch({ control, name: "date" }) || "";
  useDefaultTaxCode({
    putBackCount: form.unfinished.putBackCount,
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
    const result = await saveAnswer(onSave({ ...values, ...extras.payload() }, intent));
    applyServerFieldErrors(setError, result.fieldErrors);
    const sectionError = sectionServerError(result.fieldErrors);
    const message = result.error ?? sectionError;
    setErrorLinks(result.links);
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
  const referenceInput = (
    <>
      <Input id="reference" aria-label={config.reference.label} {...register("reference")} {...fieldErrorProps("reference", errors.reference)} />
      <FieldError name="reference" message={errors.reference?.message as string | undefined} />
    </>
  );
  const referenceField = config.reference.placement === "header" ? (
    <div className="space-y-1.5">
      <Label htmlFor="reference">{config.reference.label}</Label>
      {referenceInput}
    </div>
  ) : (
    <FormRevealField className="col-span-full" control={control} setValue={setValue} names={["reference"]} label={config.reference.label} contentClassName={FIELD_WIDTH.md}>
      {referenceInput}
    </FormRevealField>
  );

  return (
    <>
    {confirm.dialog}
    <DocumentWorkspaceLayout
      serverError={serverError}
      serverErrorLinks={errorLinks}
      banner={<UnfinishedBanner unfinished={form.unfinished} />}
      headerTitle={config.headerTitle}
      header={
        <div className="grid gap-4 md:grid-cols-3">
          <Held when={holds(held, "party")}>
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
                    options={partyChoices} noneYet={<NoneYet kind={partyField === "customerId" ? "customer" : "supplier"} />}
                    value={field.value ?? ""}
                    onValueChange={(next) => {
                      field.onChange(next);
                      setValue(invoiceField, "");
                      leaveInvoice();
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
              <FieldError name={partyField} message={partyError?.message as string | undefined} />
            </div>
          </Held>

          <Held when={holds(held, "invoice")}>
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
                        leaveInvoice();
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
                        invoice.exchangeRateSource as "Base" | "Manual" | "CBUAE" | "Typed",
                      );
                      if (next !== chosen.current) void takeInvoice(next, invoice.invoiceNumber);
                    }}
                    allowClear={config.invoice.clearLabel ? true : undefined}
                    clearLabel={config.invoice.clearLabel}
                    placeholder={config.invoice.placeholder}
                    searchPlaceholder={config.invoice.searchPlaceholder}
                    emptyText={!partyId ? config.invoice.noPartyText : theirs.isReading ? "Loading…" : theirs.error ?? config.invoice.emptyText}
                  />
                )}
              />
              {selected && (
                <p className="text-xs text-muted-foreground">
                  {config.invoice.maximumLabel} {formatMoney(selected.balanceMinor, selected.currencyCode, selected.minorUnit)}.{" "}
                  <InfoTip label="About the maximum">{config.invoice.maximumInfo}</InfoTip>
                </p>
              )}
              <FieldError name={invoiceField} message={invoiceError?.message as string | undefined} />
            </div>
          </Held>

          <Held when={holds(held, "dates")}>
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
          </Held>

          {extraHeaderFields?.({ register, control, errors })}

          {config.reference.placement === "header" && referenceField}

          {config.showTaxDate && <Held when={holds(held, "dates")}><OtherTaxDate control={control} register={register} setValue={setValue} taxCodes={taxCodes} error={errors.taxDate as { message?: string } | undefined} /></Held>}

          <Held when={holds(held, "projects")}>
          <FormRevealField className="col-span-full" control={control} setValue={setValue} names={["projectId"]} label="Project" contentClassName={FIELD_WIDTH.md}>
            <Controller
              control={control}
              name="projectId"
              render={({ field }) => (
                <Combobox ref={field.ref}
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
          </FormRevealField>
          </Held>

          {extras.headerFields}

          {currencyCode !== currency && (
            <div className="md:col-span-3">
              <span className="inline-flex items-center rounded-md border border-border bg-surface-muted/50 px-2.5 py-1 text-xs font-medium text-muted-foreground">
                Foreign currency: {currencyCode} (1 {currencyCode} = {exchangeRateToBase} {currency}{exchangeRateSource === "CBUAE" ? " · Central Bank" : exchangeRateSource === "Typed" ? " · typed" : ""})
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
            append({ ...emptyLine(), ...custom })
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
          /></Held>
          {config.reference.placement === "bottom" && (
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
        <DocumentFormFooter cancelHref={cancelHref} status={documentStatus}>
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

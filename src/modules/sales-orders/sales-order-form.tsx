"use client";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { LoaderCircle } from "lucide-react";
import { Controller, useFieldArray, useForm, useWatch } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { saveSalesOrderAction } from "./actions";
import { salesOrderInputSchema, type SalesOrderInput } from "./sales-order-input";
import type { SalesOrderStatus } from "./sales-order-service";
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
import {
  QuickCreateCustomerDialog,
  QuickCreateItemDialog,
  QuickCreateProjectDialog,
} from "@/components/documents/quick-create-modals";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { useFormDraftRecovery } from "@/hooks/use-form-draft-recovery";
import { useActionPermission } from "@/components/permissions-provider";
import type { CustomFieldInputDefinition } from "@/modules/custom-fields/custom-field-inputs";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps, fieldErrorId, applyServerFieldErrors, focusFirstInvalidField } from "@/lib/form-errors";

type Option = { id: string; name: string; defaultCurrencyCode: string | null };
type AccountOption = { id: string; name: string };
type TaxOption = { id: string; name: string; rateBasisPoints: number; vatCategory?: string | null };
type ProjectOption = { id: string; code: string; name: string; customerId?: string | null; customerIds?: string[] };
type ItemOption = { id: string; sku: string | null; name: string; salesPriceMinor: number | null; salesAccountId: string };
type QuoteOption = { id: string; quoteNumber: string; customerId: string; date?: string };

export function SalesOrderForm({
  businessId,
  orderId,
  isPrefilled = false,
  status = "draft",
  customers,
  salesAccounts,
  expenseAccounts,
  taxCodes,
  projects,
  items,
  quotes,
  currency,
  currencies,
  rates,
  initial,
  lineCustomFields = [],
}: {
  businessId: string;
  orderId?: string;
  isPrefilled?: boolean;
  status?: SalesOrderStatus;
  customers: Option[];
  salesAccounts?: AccountOption[];
  expenseAccounts?: AccountOption[];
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
  const canApprove = useActionPermission("approve");
  const canCreateCustomer = useActionPermission("create", "sales");
  const canCreateProject = useActionPermission("create", "projects");
  const canCreateItem = useActionPermission("create", "inventory");
  const [serverError, setServerError] = useState("");
  const [customerList, setCustomerList] = useState(customers);
  const [projectList, setProjectList] = useState(projects);
  const [itemList, setItemList] = useState(items);
  useEffect(() => { setCustomerList(customers); }, [customers]);
  useEffect(() => { setProjectList(projects); }, [projects]);
  useEffect(() => { setItemList(items); }, [items]);

  const [quickCustomerOpen, setQuickCustomerOpen] = useState(false);
  const [quickCustomerSeed, setQuickCustomerSeed] = useState("");
  const [quickProjectOpen, setQuickProjectOpen] = useState(false);
  const [quickProjectSeed, setQuickProjectSeed] = useState("");
  const [quickItemState, setQuickItemState] = useState<{ open: boolean; rowIndex: number; seed: string }>({
    open: false,
    rowIndex: 0,
    seed: "",
  });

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

  const resolvedSalesAccounts = salesAccounts ?? expenseAccounts ?? [];
  const defaultSalesAccount = resolvedSalesAccounts[0]?.id ?? "";

  function selectItem(index: number, itemId: string, sourceItems = itemList) {
    const item = sourceItems.find((i) => i.id === itemId);
    if (!item) {
      setValue(`lines.${index}.salesAccountId`, defaultSalesAccount, { shouldDirty: true });
      return;
    }
    setValue(`lines.${index}.description`, item.name, { shouldDirty: true, shouldTouch: true });
    if (item.salesPriceMinor != null) {
      setValue(`lines.${index}.unitPrice`, minorToCurrencyInput(item.salesPriceMinor, minorUnit), { shouldDirty: true, shouldTouch: true });
    }
    if (item.salesAccountId) {
      setValue(`lines.${index}.salesAccountId`, item.salesAccountId, { shouldDirty: true });
    }
  }

  async function save(values: SalesOrderInput, intent: "draft" | "issue") {
    setServerError("");
    draftRecovery.clearDraft();
    const result = await saveSalesOrderAction(businessId, orderId ?? null, values, intent);
    if (result.fieldErrors || result.error) {
      draftRecovery.preserveDraft(values);
    }
    if (result.fieldErrors) applyServerFieldErrors(setError, result.fieldErrors);
    if (result.error) {
      setError("root.serverError", { message: result.error });
      setServerError(result.error);
    }
  }

  const cancelHref = orderId ? `/b/${businessId}/sales/orders/${orderId}` : `/b/${businessId}/sales/orders`;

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
      headerSubtitle="A sales order is an operational commitment and does not create general ledger movements."
      headerBadge={
        !orderId ? (
          <span className="text-xs text-muted-foreground font-medium bg-muted/60 px-2 py-0.5 rounded border border-border/50">
            Order # Auto-allocated on save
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
                      setValue("exchangeRateDate", code === currency ? orderDate : "");
                      setValue("exchangeRateSource", code === currency ? "Base" : "");
                    }
                  }}
                  createAction={
                    canCreateCustomer
                      ? {
                          label: "New Customer",
                          onTrigger: (q) => {
                            setQuickCustomerSeed(q);
                            setQuickCustomerOpen(true);
                          },
                        }
                      : undefined
                  }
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
            <Label htmlFor="date">Order date</Label>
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
                  createAction={
                    canCreateProject
                      ? {
                          label: "New Project",
                          onTrigger: (q) => {
                            setQuickProjectSeed(q);
                            setQuickProjectOpen(true);
                          },
                        }
                      : undefined
                  }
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

          <DocumentCurrencyFields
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
        </div>
      }
      linesTitle="Line items"
      linesSubtitle="Select an item for inventory sales, or leave it blank for a service line."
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
              salesAccountId: defaultSalesAccount,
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
          onRequestCreateItem={
            canCreateItem
              ? (rowIndex, q) => setQuickItemState({ open: true, rowIndex, seed: q })
              : undefined
          }
          accounts={resolvedSalesAccounts}
          accountFieldName="salesAccountId"
          accountAriaLabel="sales account"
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

          <div className="form-section grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="notes">Notes <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <Textarea id="notes" rows={2} placeholder="Notes for customer..." {...register("notes")} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="terms">Terms &amp; conditions <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <Textarea id="terms" rows={2} placeholder="Order delivery and payment terms..." {...register("terms")} />
            </div>
          </div>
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
          {status === "active" ? (
            <Button permission={["save", "approve"]} type="button" disabled={isSubmitting} onClick={handleSubmit((values) => save(values, "issue"), focusFirstInvalidField)}>
              {isSubmitting && <LoaderCircle className="size-4 animate-spin" />} Save changes
            </Button>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button press permission={"save"} variant={canApprove ? "secondary" : "primary"} type="button" disabled={isSubmitting} onClick={handleSubmit((values) => save(values, "draft"), focusFirstInvalidField)}>
                {isSubmitting && <LoaderCircle className="size-4 animate-spin" />} {orderId ? "Save Draft" : "Save Draft Order"}
              </Button>
              {canApprove && (
                <Button permission={["save", "approve"]} type="button" disabled={isSubmitting} onClick={handleSubmit((values) => save(values, "issue"), focusFirstInvalidField)}>
                  {isSubmitting && <LoaderCircle className="size-4 animate-spin" />} Save &amp; Issue
                </Button>
              )}
            </div>
          )}
        </DocumentFormFooter>
      }
    />
    <QuickCreateCustomerDialog
      businessId={businessId}
      open={quickCustomerOpen}
      onOpenChange={setQuickCustomerOpen}
      initialName={quickCustomerSeed}
      defaultCurrencyCode={currencyCode}
      onCreated={(created) => {
        setCustomerList((prev) => [...prev, created]);
        setValue("customerId", created.id, { shouldDirty: true, shouldTouch: true });
        if (status === "draft") {
          const code = created.defaultCurrencyCode ?? currency;
          if (code !== getValues("currencyCode")) {
            setValue("currencyCode", code);
            setValue("exchangeRateToBase", code === currency ? "1" : "");
            setValue("exchangeRateDate", code === currency ? orderDate : "");
            setValue("exchangeRateSource", code === currency ? "Base" : "");
          }
        }
      }}
    />
    <QuickCreateProjectDialog
      businessId={businessId}
      open={quickProjectOpen}
      onOpenChange={setQuickProjectOpen}
      initialName={quickProjectSeed}
      defaultCustomerId={customerId ?? ""}
      customers={customerList}
      onCreated={(created) => {
        setProjectList((prev) => [...prev, created]);
        if (!created.customerId || !customerId || created.customerId === customerId) {
          setValue("projectId", created.id, { shouldDirty: true, shouldTouch: true });
        }
      }}
    />
    <QuickCreateItemDialog
      businessId={businessId}
      open={quickItemState.open}
      onOpenChange={(open) => setQuickItemState((prev) => ({ ...prev, open }))}
      initialName={quickItemState.seed}
      defaultMode="sales"
      onCreated={(created) => {
        const nextItem: ItemOption = {
          id: created.id,
          sku: created.sku,
          name: created.name,
          salesPriceMinor: created.salesPriceMinor,
          salesAccountId: created.salesAccountId,
        };
        const nextItems = [...itemList, nextItem];
        setItemList(nextItems);
        setValue(`lines.${quickItemState.rowIndex}.itemId`, created.id, { shouldDirty: true, shouldTouch: true });
        selectItem(quickItemState.rowIndex, created.id, nextItems);
      }}
    />
    </>
  );
}

"use client";

import { NoneYet } from "@/components/none-yet";
import { Held, holds } from "@/components/documents/held-fields";
import type { EditLock } from "@/modules/documents/engine/invoice-edit-lock";
import { partyOptions } from "@/components/documents/party-options";
import { saveAnswer } from "@/lib/action-result";
import { useMemo, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useFieldArray, useWatch, type Control } from "react-hook-form";
import type { DocumentLink } from "@/lib/document-links";
import { useSaveForm } from "@/hooks/use-save-form";
import { useMadeMeanwhile } from "@/components/documents/use-made-meanwhile";
import { useFillFrom, type FillSource } from "@/hooks/use-fill-from";
import { DocumentFormFooter } from "@/components/document-form-footer";
import { DocumentLineTable, DocumentWorkspaceLayout, LineColumnsMenu, useDocumentColumnVisibility } from "@/components/documents";
import { useActionPermission } from "@/components/permissions-provider";
import { plainAmountMinor } from "@/components/documents/document-line-table";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { Combobox } from "@/components/ui/combobox";
import { FieldError } from "@/components/ui/field-error";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormRevealField } from "@/components/ui/reveal-field";
import { Textarea } from "@/components/ui/textarea";
import { formatMoney } from "@/core/format";
import { applyServerFieldErrors, fieldErrorId, fieldErrorProps, focusFirstInvalidField, refuseSave } from "@/lib/form-errors";
import { itemLineText } from "./item-line-text";
import { projectOptions, projectsForCustomer } from "@/modules/projects/project-options";
import { itemPriceInput } from "@/modules/currency/conversion";
import { sectionFormError, sectionServerError, useDocumentSectionSlots } from "@/modules/document-sections/components/document-section-slots";
import type { CustomFieldInputDefinition } from "@/modules/custom-fields/custom-field-inputs";
import type { DocumentFormExtras } from "@/modules/documents/document-extras-input";
import { useDocumentFormExtras } from "@/modules/documents/use-document-form-extras";
import type { TermsSectionOption } from "@/modules/document-sections/terms-options";
import { saveDeliveryNoteAction } from "./delivery-note-actions";
import { deliveryNoteInputSchema, type DeliveryNoteInput } from "./delivery-note-input";
import { stockDocumentLinksAction } from "./stock-document-link-actions";
import { NotRead } from "@/components/documents/not-read";
import { usePartyDocuments } from "@/hooks/use-party-documents";
import { saveGoodsReceiptAction } from "./goods-receipt-actions";
import { goodsReceiptInputSchema, type GoodsReceiptInput } from "./goods-receipt-input";
import type { InventoryDocumentStatus } from "./inventory-document";

export type StockDocumentKind = "delivery-note" | "goods-receipt";
export type StockDocumentLinkOption = { id: string; number: string; date: string; partyId: string };
export type StockDocumentLinks = Record<"quotes" | "orders" | "invoices", StockDocumentLinkOption[]>;

/** What differs between a delivery note and a goods receipt; the lines, sections, stock and saving are shared. */
const CONFIG = {
  "delivery-note": {
    basePath: "/sales/delivery-notes",
    title: "Delivery details",
    schema: deliveryNoteInputSchema,
    save: saveDeliveryNoteAction,
    direction: "sales",
    party: { field: "customerId", label: "Customer", noun: "customer" },
    dateLabel: "Delivery date",
    referenceLabel: "Customer PO no.",
    links: { quote: ["salesQuoteId", "Sales quote"], order: ["salesOrderId", "Sales order"], invoice: ["salesInvoiceId", "Sales invoice"] },
    price: { field: "unitPrice", label: "Unit price", itemPrice: "salesPriceMinor", optional: true },
    postLabel: "Post delivery note",
    blankLine: { itemId: "", description: "", quantity: "1", unitPrice: "", projectId: "", salesInvoiceLineId: "" },
  },
  "goods-receipt": {
    basePath: "/purchases/goods-receipts",
    title: "Details",
    schema: goodsReceiptInputSchema,
    save: saveGoodsReceiptAction,
    direction: "purchases",
    party: { field: "supplierId", label: "Supplier", noun: "supplier" },
    dateLabel: "Date received",
    referenceLabel: "Supplier delivery note no.",
    links: { quote: ["purchaseQuoteId", "Purchase quote"], order: ["purchaseOrderId", "Purchase order"], invoice: ["purchaseInvoiceId", "Purchase invoice"] },
    // The cost stock is valued at, so it always shows.
    price: { field: "unitCost", label: "Unit cost", itemPrice: "purchasePriceMinor", optional: false },
    postLabel: "Post goods receipt",
    blankLine: { itemId: "", description: "", quantity: "1", unitCost: "0.00", projectId: "", purchaseOrderLineId: "", purchaseInvoiceLineId: "" },
  },
} as const;

type Item = { id: string; sku: string | null; name: string; description: string | null; salesPriceMinor: number | null; purchasePriceMinor: number | null; trackStock: boolean };
type Project = { id: string; code: string; name: string; customerId?: string | null; customerIds?: string[]; customerName?: string | null };

export type StockDocumentFormProps = {
  kind: StockDocumentKind;
  businessId: string;
  documentId?: string;
  status?: InventoryDocumentStatus;
  parties: { id: string; name: string; isActive?: boolean }[];
  items: Item[];
  /** Active ones, the default first. */
  locations: { id: string; code: string; name: string }[];
  /** False while the business has only one location: the field is not shown and the server fills it in. */
  usesLocations: boolean;
  projects: Project[];
  /** Those of the party it starts with, or the newest of everyone. */
  links: StockDocumentLinks;
  termsOptions: TermsSectionOption[];
  /** The business keeps stock, or this document moved some. Off: proof only, and no word about stock. */
  stockKept: boolean;
  /** This document moved stock: its form always says so. Else only once an item on it is tracked. */
  movedStock: boolean;
  /** This person may post stock. */
  stockAvailable: boolean;
  currencies: { code: string; minorUnit: number }[];
  baseCurrency: string;
  formExtras?: DocumentFormExtras;
  lineCustomFields?: CustomFieldInputDefinition[];
  /** What its stock holds (`stockDocumentEditLock`): those fields are grey. */
  held?: EditLock["held"];
  initial: DeliveryNoteInput | GoodsReceiptInput;
};

/** The total of a document's own prices, before VAT; shown while the prices are. */
function PlainTotal({ control, field, currencyCode, minorUnit }: { control: Control<any>; field: string; currencyCode: string; minorUnit: number }) {
  const lines = (useWatch({ control, name: "lines" }) ?? []) as Record<string, unknown>[];
  const total = lines.reduce((sum, line) => sum + plainAmountMinor(line?.quantity, line?.[field], minorUnit), 0);
  return (
    <div className="flex items-center justify-between gap-4 text-sm font-semibold">
      <span>Total before VAT</span>
      <span className="money tabular-nums">{formatMoney(total, currencyCode, minorUnit)}</span>
    </div>
  );
}

const initialPartyOf = (initial: DeliveryNoteInput | GoodsReceiptInput) => ("customerId" in initial ? initial.customerId : "supplierId" in initial ? initial.supplierId : "") || "";

export function StockDocumentForm({
  kind,
  businessId,
  documentId,
  status = "draft",
  parties,
  items,
  locations,
  usesLocations,
  projects,
  links: startLinks,
  termsOptions,
  stockKept,
  movedStock,
  stockAvailable,
  currencies,
  baseCurrency,
  formExtras,
  lineCustomFields = [],
  held,
  initial,
}: StockDocumentFormProps) {
  const config = CONFIG[kind];
  const { party, links } = config;
  // Without stock the cost of goods received says nothing, so it is left to the Columns menu.
  const price = { ...config.price, optional: config.price.optional || !stockKept };
  // A storekeeper receives quantities; what they cost is found when the receipt is saved.
  const mayPrice = useActionPermission("view", "costs") || kind === "delivery-note";
  const [serverError, setServerError] = useState("");
  const extras = useDocumentFormExtras(formExtras);
  const form = useSaveForm<any>({ resolver: zodResolver(config.schema as never), mode: "onSubmit", reValidateMode: "onChange", defaultValues: { ...initial, locationId: initial.locationId || locations[0]?.id || "", updatesStock: stockKept && initial.updatesStock !== false } }, { beside: extras.beside });
  const { register, control, handleSubmit, setError, setValue, getValues, formState: { errors, isSubmitting } } = form;
  const { fields, append, remove, insert, move, replace } = useFieldArray({ control, name: "lines" });
  const fillFrom = useFillFrom(form, initial, !documentId);
  const [errorLinks, setErrorLinks] = useState<readonly DocumentLink[]>();
  const meanwhile = useMadeMeanwhile({ setValue, orderField: links.order[0], setLines: replace, onFilled: () => setServerError("") });
  const { order: orderSince } = meanwhile;
  const sectionSlots = useDocumentSectionSlots({ control, setValue, getValues, termsOptions, behindMore: kind === "goods-receipt" });
  const columns = useDocumentColumnVisibility({ lines: initial.lines, discounts: false, lineTaxCodes: false });
  const [pricesShown, setPricesShown] = useState(!price.optional && mayPrice);
  const plainPrice = useMemo(() => ({ field: price.field, label: price.label, shown: pricesShown }), [price.field, price.label, pricesShown]);

  const partyId: string = useWatch({ control, name: party.field }) || "";
  const theirs = usePartyDocuments(partyId, { partyId: initialPartyOf(initial), rows: startLinks }, async (id) => {
    const { links, error } = await stockDocumentLinksAction(businessId, kind, id);
    return { rows: links, error };
  });
  const { quotes, orders, invoices } = theirs.rows;
  const orderList = orderSince && !orders.some((order) => order.id === orderSince.id) ? [...orders, { ...orderSince, date: "" }] : orders;
  const tracked = useMemo(() => new Set(items.filter((item) => item.trackStock).map((item) => item.id)), [items]);
  const hasStockItem = useWatch({ control, name: "lines", compute: (lines: { itemId?: string }[] | undefined) => Boolean(lines?.some((line) => tracked.has(line.itemId ?? ""))) });
  const asksStock = stockKept && (movedStock || hasStockItem);
  const updatesStock = Boolean(useWatch({ control, name: "updatesStock" })) && asksStock;
  // A goods receipt has no currency of its own: its costs are in the base currency.
  const currencyCode = (useWatch({ control, name: "currencyCode" }) as string | undefined) || baseCurrency;
  const minorUnit = currencies.find((entry) => entry.code === currencyCode)?.minorUnit ?? 2;

  const availableProjects = useMemo(() => projectsForCustomer(projects, kind === "goods-receipt" ? null : partyId), [kind, projects, partyId]);

  function selectItem(index: number, itemId: string) {
    const item = items.find((entry) => entry.id === itemId);
    if (!item) return;
    setValue(`lines.${index}.description`, itemLineText(item), { shouldDirty: true, shouldTouch: true });
    const minor = item[price.itemPrice];
    if (minor != null && (pricesShown || (!price.optional && mayPrice))) setValue(`lines.${index}.${price.field}`, itemPriceInput(minor, minorUnit, currencyCode === baseCurrency ? "1" : ""), { shouldDirty: true, shouldTouch: true });
  }

  async function save(values: any, intent: "draft" | "post") {
    setServerError("");
    meanwhile.take(undefined);
    if (sectionSlots.busy) return refuseSave(setError, setServerError, sectionSlots.busy);
    const missing = extras.missingRequired();
    if (missing) return refuseSave(setError, setServerError, `"${missing}" is required.`);
    const result = await saveAnswer(config.save(businessId, documentId ?? null, { ...values, ...extras.payload(), ...(usesLocations && updatesStock ? {} : { locationId: "" }) }, intent));
    if (!result) return;
    if (result.fieldErrors) applyServerFieldErrors(setError, result.fieldErrors);
    const message = sectionServerError(result.fieldErrors) ?? result.error;
    setErrorLinks(result.links);
    meanwhile.take(result.meanwhile);
    if (message) refuseSave(setError, setServerError, message);
  }
  function onInvalid(formErrors: Parameters<typeof focusFirstInvalidField>[0]) {
    const sectionError = sectionFormError(formErrors as Record<string, unknown>);
    if (sectionError) setServerError(sectionError);
    focusFirstInvalidField(formErrors);
  }

  const listHref = `/b/${businessId}${config.basePath}`;
  const partyError = errors[party.field]?.message as string | undefined;
  const linkField = (source: FillSource, [field, label]: readonly [string, string], options: StockDocumentLinkOption[]) => (
    <FormRevealField className="md:col-span-3" control={control} setValue={setValue} names={[field]} label={label} contentClassName={FIELD_WIDTH.md}>
      <Controller
        control={control}
        name={field}
        render={({ field: input }) => (
          <Combobox
            ref={input.ref}
            id={field}
            ariaLabel={label}
            options={options.filter((option) => !partyId || option.partyId === partyId).map((option) => ({ value: option.id, label: option.number, description: option.date }))}
            value={input.value ?? ""}
            onValueChange={(next) => {
              input.onChange(next);
              const chosen = options.find((option) => option.id === next);
              if (chosen && !getValues(party.field)) setValue(party.field, chosen.partyId, { shouldDirty: true });
              fillFrom(source, next);
            }}
            allowClear
            clearLabel={`No ${label.toLowerCase()}`}
            placeholder={`Choose a ${label.toLowerCase()}…`}
            searchPlaceholder={`Search ${label.toLowerCase()}s…`}
            emptyText={theirs.isReading ? "Loading…" : partyId ? undefined : `Not found. Choose the ${party.noun} to see older ones.`}
          />
        )}
      />
    </FormRevealField>
  );

  return (
    <DocumentWorkspaceLayout
      banner={<UnfinishedBanner unfinished={form.unfinished} />}
      serverError={serverError}
      serverErrorLinks={errorLinks}
      serverErrorAction={meanwhile.button}
      headerTitle={config.title}
      header={
        <div className="grid gap-4 md:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor={party.field} required>{party.label}</Label>
            <Controller
              control={control}
              name={party.field}
              render={({ field }) => (
                <Combobox
                  ref={field.ref}
                  id={party.field}
                  ariaLabel={party.label}
                  ariaInvalid={!!partyError}
                  ariaDescribedBy={partyError ? fieldErrorId(party.field) : undefined}
                  options={partyOptions(parties)}
                  noneYet={<NoneYet kind={party.field === "customerId" ? "customer" : "supplier"} />}
                  value={field.value ?? ""}
                  onValueChange={field.onChange}
                  placeholder={`Choose a ${party.noun}…`}
                  searchPlaceholder={`Search ${party.noun}s…`}
                />
              )}
            />
            <FieldError name={party.field} message={partyError} />
            <NotRead error={theirs.error} retry={theirs.retry} />
          </div>
          <Held when={holds(held, "dates")}>
            <div className="space-y-1.5">
              <Label htmlFor="date" required>{config.dateLabel}</Label>
              <Input id="date" type="date" {...register("date")} {...fieldErrorProps("date", errors.date as { message?: string } | undefined)} />
              <FieldError name="date" message={errors.date?.message as string | undefined} />
            </div>
          </Held>
          <Held when={holds(held, "goods")}>
          {usesLocations && updatesStock && (
            <div className="space-y-1.5">
              <Label htmlFor="locationId">Location</Label>
              <Controller
                control={control}
                name="locationId"
                render={({ field }) => (
                  <Combobox
                    ref={field.ref}
                    id="locationId"
                    ariaLabel="Location"
                    options={locations.map((location) => ({ value: location.id, label: `${location.code} · ${location.name}`, keywords: [location.code, location.name] }))}
                    value={field.value ?? ""}
                    onValueChange={field.onChange}
                    placeholder="Choose a location…"
                    searchPlaceholder="Search locations…"
                  />
                )}
              />
            </div>
          )}
          {asksStock && (stockAvailable || updatesStock) && (
            <Controller
              control={control}
              name="updatesStock"
              render={({ field }) => <CheckboxField className="md:col-span-3" checked={Boolean(field.value)} onCheckedChange={(checked) => field.onChange(Boolean(checked))} label="Update stock" />}
            />
          )}
          </Held>
          {linkField("quoteId", links.quote, quotes)}
          {linkField("orderId", links.order, orderList)}
          {linkField("invoiceId", links.invoice, invoices)}
          <Held when={holds(held, "projects")}><FormRevealField className="md:col-span-3" control={control} setValue={setValue} names={["projectId"]} label="Project" contentClassName={FIELD_WIDTH.md}>
            <Controller
              control={control}
              name="projectId"
              render={({ field }) => (
                <Combobox
                  ref={field.ref}
                  id="projectId"
                  ariaLabel="Project"
                  options={projectOptions(availableProjects)}
                  value={field.value ?? ""}
                  onValueChange={field.onChange}
                  allowClear
                  clearLabel="No project"
                  placeholder="No project"
                  searchPlaceholder="Search project…"
                />
              )}
            />
          </FormRevealField></Held>
          <FormRevealField className="md:col-span-3" control={control} setValue={setValue} names={["reference"]} label={config.referenceLabel} contentClassName={FIELD_WIDTH.md}>
            <Input id="reference" aria-label={config.referenceLabel} {...register("reference")} />
          </FormRevealField>
          <FormRevealField className="md:col-span-3" control={control} setValue={setValue} names={["subject"]} label="Subject" contentClassName={FIELD_WIDTH.lg}>
            <Input id="subject" aria-label="Subject" {...register("subject")} {...fieldErrorProps("subject", errors.subject as { message?: string } | undefined)} />
            <FieldError name="subject" message={errors.subject?.message as string | undefined} />
          </FormRevealField>
          <FormRevealField className="md:col-span-3" control={control} setValue={setValue} names={["notes"]} label="Notes" contentClassName={FIELD_WIDTH.lg}>
            <Textarea id="notes" aria-label="Notes" rows={2} {...register("notes")} />
          </FormRevealField>
          {extras.headerFields}
        </div>
      }
      beforeLines={sectionSlots.beforeLines}
      afterLines={sectionSlots.afterLines}
      linesActions={
        <LineColumnsMenu
          showLineNumber={columns.showLineNumber}
          onShowLineNumberChange={columns.setShowLineNumber}
          showDescription={columns.showDescription}
          onShowDescriptionChange={columns.setShowDescription}
          showLineProjects={columns.showLineProjects}
          onShowLineProjectsChange={columns.setShowLineProjects}
          {...(price.optional && mayPrice ? { showPrices: pricesShown, onShowPricesChange: setPricesShown } : {})}
        />
      }
      lines={
        <DocumentLineTable
          direction={config.direction}
          register={register}
          control={control}
          setValue={setValue}
          errors={errors}
          fields={fields}
          onAppend={(custom) => append({ ...config.blankLine, customFields: {}, ...custom })}
          onRemove={remove}
          onDuplicate={(index) => insert(index + 1, { ...getValues(`lines.${index}`) })}
          onMove={move}
          items={items.length ? items : undefined}
          onItemSelect={selectItem}
          projects={availableProjects}
          currencyCode={currencyCode}
          minorUnit={minorUnit}
          plainPrice={plainPrice}
          held={held}
          lineCustomFields={lineCustomFields}
          showLineNumber={columns.showLineNumber}
          showDescription={columns.showDescription}
          showDiscounts={false}
          showLineTaxCodes={false}
          showLineProjects={columns.showLineProjects}
          onShowLineProjectsChange={columns.setShowLineProjects}
        />
      }
      bottomRight={pricesShown ? <PlainTotal control={control} field={price.field} currencyCode={currencyCode} minorUnit={minorUnit} /> : undefined}
      afterBottom={sectionSlots.termsEditor}
      footer={
        <DocumentFormFooter cancelHref={documentId ? `${listHref}/${documentId}` : listHref} status={status}>
          {status === "posted" ? (
            <Button press permission={["save", "post"]} type="button" loading={isSubmitting} onClick={handleSubmit((values) => save(values, "post"), onInvalid)}>
              Save changes
            </Button>
          ) : (
            <>
              <Button press permission="save" variant="secondary" type="button" loading={isSubmitting} onClick={handleSubmit((values) => save(values, "draft"), onInvalid)}>
                Save draft
              </Button>
              <Button press permission={["save", "post"]} type="button" loading={isSubmitting} onClick={handleSubmit((values) => save(values, "post"), onInvalid)}>
                {config.postLabel}
              </Button>
            </>
          )}
        </DocumentFormFooter>
      }
    />
  );
}

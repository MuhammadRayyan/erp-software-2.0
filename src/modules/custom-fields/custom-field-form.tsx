"use client";

import { recordNotice } from "@/lib/saved-notice";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { ArrowDown, ArrowUp, EyeOff, Plus, Printer, Trash2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { DialogContent, DialogDescription, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { ListRowActions } from "@/components/list-row-actions";
import { isRowOpenClick } from "@/components/ui/data-table";
import { DragGrip } from "@/components/drag-grip";
import { moveItem } from "@/components/reorder-list-model";
import { SmoothOrder } from "@/components/smooth-order";
import { useChosenOrder, useDragReorder } from "@/components/use-drag-reorder";
import { useActionPermission } from "@/components/permissions-provider";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { FormError } from "@/components/form-error";
import type { CustomFieldDefinitionRow } from "./custom-field-service";
import { createCustomFieldAction, deleteCustomFieldAction, moveCustomFieldAction, updateCustomFieldAction } from "./actions";
import type { CustomFieldEntityType, CustomFieldFieldType } from "./custom-field-input";
import { fieldErrorProps } from "@/lib/form-errors";
import { InfoTip } from "@/components/ui/info-tip";
import { saveAnswer } from "@/lib/action-result";

const entityTypeLabels: Record<CustomFieldEntityType, string> = {
  customer: "Customers",
  supplier: "Suppliers",
  sales_invoice: "Sales invoices",
  sales_quote: "Sales quotes",
  sales_order: "Sales orders",
  sales_credit_note: "Credit notes",
  purchase_quote: "Purchase quotes",
  purchase_order: "Purchase orders",
  purchase_invoice: "Purchase invoices",
  debit_note: "Debit notes",
  sales_invoice_line: "Sales invoice lines",
  sales_quote_line: "Sales quote lines",
  sales_order_line: "Sales order lines",
  sales_credit_note_line: "Credit note lines",
  purchase_quote_line: "Purchase quote lines",
  purchase_order_line: "Purchase order lines",
  purchase_invoice_line: "Purchase invoice lines",
  debit_note_line: "Debit note lines",
  sales_proforma: "Pro forma invoices",
  purchase_proforma: "Supplier pro formas",
  sales_proforma_line: "Pro forma invoice lines",
  purchase_proforma_line: "Supplier pro forma lines",
  delivery_note: "Delivery notes",
  goods_receipt: "Goods receipts",
  delivery_note_line: "Delivery note lines",
  goods_receipt_line: "Goods receipt lines",
  receipt: "Receipts",
  supplier_payment: "Payments",
  employee: "Employees",
};

const fieldTypeLabels: Record<CustomFieldFieldType, string> = {
  text: "Text",
  number: "Number",
  date: "Date",
  select: "Select",
  checkbox: "Checkbox",
};

type FormValues = {
  entityType: CustomFieldEntityType;
  name: string;
  fieldType: CustomFieldFieldType;
  selectOptions: string[];
  isRequired: boolean;
  showInList: boolean;
  showOnPdf: boolean;
};

const emptyValues: FormValues = {
  entityType: "customer",
  name: "",
  fieldType: "text",
  selectOptions: [],
  isRequired: false,
  showInList: false,
  showOnPdf: true,
};

const headerGroups: CustomFieldEntityType[] = [
  "customer",
  "supplier",
  "sales_invoice",
  "sales_quote",
  "sales_order",
  "sales_proforma",
  "sales_credit_note",
  "delivery_note",
  "receipt",
  "purchase_invoice",
  "purchase_quote",
  "purchase_order",
  "purchase_proforma",
  "debit_note",
  "goods_receipt",
  "supplier_payment",
  "employee",
];

const lineGroups: CustomFieldEntityType[] = [
  "sales_invoice_line",
  "sales_quote_line",
  "sales_order_line",
  "sales_proforma_line",
  "sales_credit_note_line",
  "delivery_note_line",
  "purchase_invoice_line",
  "purchase_quote_line",
  "purchase_order_line",
  "purchase_proforma_line",
  "debit_note_line",
  "goods_receipt_line",
];

const ENTITY_TYPE_OPTIONS = [
  ...headerGroups.map((et) => ({ value: et, label: entityTypeLabels[et], description: "Customers, suppliers, employees and documents" })),
  ...lineGroups.map((et) => ({ value: et, label: entityTypeLabels[et], description: "Document lines" })),
];

const FIELD_TYPE_OPTIONS = [
  { value: "text", label: "Text" },
  { value: "number", label: "Number" },
  { value: "date", label: "Date" },
  { value: "select", label: "Select" },
  { value: "checkbox", label: "Checkbox" },
];

export function CustomFieldsManager({
  businessId,
  definitions,
}: {
  businessId: string;
  definitions: CustomFieldDefinitionRow[];
}) {
  const router = useRouter();
  const canEdit = useActionPermission("edit");
  const [scopeTab, setScopeTab] = useState<"header" | "line">("header");
  const [editing, setEditing] = useState<CustomFieldDefinitionRow | null | undefined>(undefined);
  const [values, setValues] = useState<FormValues>(emptyValues);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [serverError, setServerError] = useState("");
  const [pending, setPending] = useState(false);
  const [deleting, setDeleting] = useState<CustomFieldDefinitionRow | null>(null);
  const [deletePending, setDeletePending] = useState(false);

  function open(definition?: CustomFieldDefinitionRow, presetEntityType?: CustomFieldEntityType) {
    setEditing(definition ?? null);
    setValues(
      definition
        ? {
            entityType: definition.entityType,
            name: definition.name,
            fieldType: definition.fieldType,
            selectOptions: definition.selectOptions,
            isRequired: definition.isRequired,
            showInList: definition.showInList,
            showOnPdf: definition.showOnPdf,
          }
        : {
            ...emptyValues,
            entityType: presetEntityType ?? (scopeTab === "line" ? "sales_invoice_line" : "customer"),
          },
    );
    setErrors({});
    setServerError("");
  }

  async function save() {
    setPending(true);
    const payload = {
      ...values,
      name: values.name.trim(),
      selectOptions: values.selectOptions.map((option) => option.trim()).filter((option) => option !== ""),
    };
    const result = editing
      ? await saveAnswer(updateCustomFieldAction(businessId, editing.id, payload))
      : await saveAnswer(createCustomFieldAction(businessId, payload));
    setPending(false);
    setErrors(result.fieldErrors ?? {});
    if (result.error) return setServerError(result.error);
    setEditing(undefined);
    toast.success(recordNotice("Custom field", !editing));
    router.refresh();
  }

  async function remove() {
    if (!deleting) return;
    setDeletePending(true);
    const result = await saveAnswer(deleteCustomFieldAction(businessId, deleting.id));
    setDeletePending(false);
    if (result.error) return toast.error(result.error);
    setDeleting(null);
    toast.success("Custom field deleted");
    router.refresh();
  }

  const groups = scopeTab === "line" ? lineGroups : headerGroups;
  const headerCount = definitions.filter((d) => !d.entityType.endsWith("_line")).length;
  const lineCount = definitions.filter((d) => d.entityType.endsWith("_line")).length;

  return (
    <>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          ariaLabel="Field scope"
          size="md"
          value={scopeTab}
          onValueChange={setScopeTab}
          options={[
            { value: "header", label: `Main fields (${headerCount})` },
            { value: "line", label: `Line fields (${lineCount})` },
          ]}
        />
        <Button permission="edit" onClick={() => open()}>
          <Plus className="size-4" /> New custom field
        </Button>
      </div>

      <div className="space-y-8">
        {groups.map((entityType) => {
          const group = definitions.filter((definition) => definition.entityType === entityType);
          return (
            <section key={entityType}>
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-semibold tracking-wide text-muted-foreground uppercase">
                  {entityTypeLabels[entityType]} <span className="font-normal">({group.length})</span>
                </h2>
                {group.length > 0 && (
                  <Button permission="edit" variant="ghost" size="sm" onClick={() => open(undefined, entityType)}>
                    <Plus className="size-3.5" /> Add
                  </Button>
                )}
              </div>
              {group.length === 0 ? (
                <div className="flex items-center justify-between rounded-lg border border-dashed border-border bg-surface px-4 py-3 text-xs text-muted-foreground">
                  <span>No custom fields configured for {entityTypeLabels[entityType].toLowerCase()}.</span>
                  <Button permission="edit" variant="ghost" size="sm" className="h-7 text-xs" onClick={() => open(undefined, entityType)}>
                    <Plus className="size-3.5" /> Add field
                  </Button>
                </div>
              ) : (
                <CustomFieldTable
                  businessId={businessId}
                  definitions={group}
                  canEdit={canEdit}
                  onOpen={open}
                  onDelete={setDeleting}
                />
              )}
            </section>
          );
        })}
      </div>

      <DialogRoot open={editing !== undefined} onOpenChange={(isOpen) => !isOpen && setEditing(undefined)}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>{editing ? "Edit custom field" : "New custom field"}</DialogTitle>
          <div className="mt-5 space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="custom-field-entity" required>Applies to</Label>
                <Select id="custom-field-entity" ariaLabel="Applies to" value={values.entityType} onValueChange={(value) => setValues((current) => ({ ...current, entityType: value as CustomFieldEntityType }))} options={ENTITY_TYPE_OPTIONS} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="custom-field-type" required>Field type</Label>
                <Select id="custom-field-type" ariaLabel="Field type" value={values.fieldType} onValueChange={(value) => setValues((current) => ({ ...current, fieldType: value as CustomFieldFieldType, selectOptions: value === "select" ? current.selectOptions : [] }))} options={FIELD_TYPE_OPTIONS} />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="custom-field-name" required>Name</Label>
              <Input id="custom-field-name" value={values.name} onChange={(event) => setValues((current) => ({ ...current, name: event.target.value }))} {...fieldErrorProps("name", errors.name)} />
              {errors.name && <p className="field-error">{errors.name[0]}</p>}
            </div>
            {values.fieldType === "select" && (
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5">
                  <Label required>Options</Label>
                  <InfoTip label="About options">People choose one of these values. Empty rows are removed when you save.</InfoTip>
                </div>
                <div className="space-y-2">
                  {values.selectOptions.map((option, index) => (
                    <div key={index} className="flex items-center gap-2">
                      <Input
                        value={option}
                        aria-label={`Option ${index + 1}`}
                        onChange={(event) => setValues((current) => ({
                          ...current,
                          selectOptions: current.selectOptions.map((item, itemIndex) => itemIndex === index ? event.target.value : item),
                        }))}
                      />
                      <Button variant="ghost" size="icon" aria-label={`Remove option ${index + 1}`} onClick={() => setValues((current) => ({ ...current, selectOptions: current.selectOptions.filter((_, itemIndex) => itemIndex !== index) }))}>
                        <X className="size-3.5" />
                      </Button>
                    </div>
                  ))}
                </div>
                <Button variant="secondary" size="sm" disabled={values.selectOptions.length >= 20} onClick={() => setValues((current) => ({ ...current, selectOptions: [...current.selectOptions, ""] }))}>
                  <Plus className="size-3.5" /> Add option
                </Button>
                {errors.selectOptions && <p className="field-error">{errors.selectOptions[0]}</p>}
              </div>
            )}
            <CheckboxField className="min-h-9 items-center" checked={values.isRequired} onCheckedChange={(checked) => setValues((current) => ({ ...current, isRequired: Boolean(checked) }))} label="Required" />
            {!values.entityType.endsWith("_line") && (
              <CheckboxField className="min-h-9 items-center" checked={values.showInList} onCheckedChange={(checked) => setValues((current) => ({ ...current, showInList: Boolean(checked) }))} label="Shows in list" />
            )}
            <CheckboxField className="min-h-9 items-center" checked={values.showOnPdf} onCheckedChange={(checked) => setValues((current) => ({ ...current, showOnPdf: Boolean(checked) }))} aria-label="Show on printed PDFs" label="Show on printed PDFs & document previews" />
          </div>
          {serverError && <FormError message={serverError} />}
          <div className="mt-5 flex justify-end gap-2">
            <Button press variant="ghost" onClick={() => setEditing(undefined)}>Cancel</Button>
            <Button permission={"save"} onClick={save} disabled={pending}>{editing ? "Save changes" : "Create field"}</Button>
          </div>
        </DialogContent>
      </DialogRoot>

      <DialogRoot open={deleting !== null} onOpenChange={(isOpen) => !isOpen && setDeleting(null)}>
        <DialogContent>
          <DialogTitle>Delete {deleting?.name}?</DialogTitle>
          <DialogDescription>This removes the field and every value stored on {deleting ? entityTypeLabels[deleting.entityType].toLowerCase() : "records"}. This cannot be undone.</DialogDescription>
          <div className="mt-5 flex justify-end gap-2">
            <Button press variant="secondary" onClick={() => setDeleting(null)}>Cancel</Button>
            <Button permission={"delete"} variant="danger" onClick={remove} disabled={deletePending}><Trash2 className="size-4" /> Delete field</Button>
          </div>
        </DialogContent>
      </DialogRoot>
    </>
  );
}

/** The fields of one record type, in the order they show on its form. */
function CustomFieldTable({ businessId, definitions, canEdit, onOpen, onDelete }: {
  businessId: string;
  definitions: CustomFieldDefinitionRow[];
  canEdit: boolean;
  onOpen: (definition: CustomFieldDefinitionRow) => void;
  onDelete: (definition: CustomFieldDefinitionRow) => void;
}) {
  const router = useRouter();
  const rows = useRef<HTMLTableSectionElement>(null);
  const [moving, setMoving] = useState(false);
  const { order, choose } = useChosenOrder(definitions.map((definition) => definition.id));
  const shown = order.map((id) => definitions.find((definition) => definition.id === id)!);

  async function save(next: string[], id: string) {
    choose(next);
    setMoving(true);
    const result = await moveCustomFieldAction(businessId, id, next.indexOf(id)).catch(() => ({ error: "The custom field could not be moved." }));
    setMoving(false);
    if (result.error) {
      choose(null);
      toast.error(result.error);
    } else router.refresh();
  }
  const { gripProps } = useDragReorder({ container: rows, disabled: moving, onReorder: (next, id) => void save(next, id) });
  const step = (index: number, by: -1 | 1) => void save(moveItem(order, order[index], index + by), order[index]);

  return (
    <div className="data-panel overflow-x-auto">
      <table className="data-table min-w-table-lg">
        <thead>
          <tr>
            <th>Name</th>
            <th>Type</th>
            <th>Required</th>
            <th>Shows in list</th>
            <th>Printed PDF</th>
            <th className="w-24"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody ref={rows}>
          <SmoothOrder container={rows} order={order.join("|")}>
          {shown.map((definition, index) => (
            <tr key={definition.id} data-reorder-id={definition.id} className={canEdit ? "group cursor-pointer" : undefined} onClick={canEdit ? (event) => { if (isRowOpenClick(event)) onOpen(definition); } : undefined}>
              <td className="font-medium">
                <span className="flex items-center gap-1.5">
                  {canEdit && shown.length > 1 ? <DragGrip {...gripProps(definition.id)} className="-ml-1.5" /> : null}
                  <span>
                    {definition.name}
                    {definition.fieldType === "select" && definition.selectOptions.length > 0 && (
                      <span className="block text-xs text-muted-foreground">{definition.selectOptions.join(" · ")}</span>
                    )}
                  </span>
                </span>
              </td>
              <td>{fieldTypeLabels[definition.fieldType]}</td>
              <td>{definition.isRequired ? <Badge tone="warning">Required</Badge> : <Badge tone="neutral">Optional</Badge>}</td>
              <td>{definition.showInList ? <Badge tone="info">In list</Badge> : <Badge tone="neutral">Form only</Badge>}</td>
              <td>
                {definition.showOnPdf ? (
                  <Badge tone="success" className="gap-1">
                    <Printer className="size-3" /> Print on PDF
                  </Badge>
                ) : (
                  <Badge tone="neutral" className="gap-1">
                    <EyeOff className="size-3" /> Internal only
                  </Badge>
                )}
              </td>
              <td className="text-right">
                <ListRowActions
                  name={definition.name}
                  onEdit={() => onOpen(definition)}
                  onDelete={() => onDelete(definition)}
                  deletePermission="delete"
                  menu={
                    canEdit ? (
                      <>
                        <DropdownMenuItem disabled={index === 0 || moving} onSelect={() => step(index, -1)}>
                          <ArrowUp className="size-4 text-muted-foreground" /> Move up
                        </DropdownMenuItem>
                        <DropdownMenuItem disabled={index === shown.length - 1 || moving} onSelect={() => step(index, 1)}>
                          <ArrowDown className="size-4 text-muted-foreground" /> Move down
                        </DropdownMenuItem>
                      </>
                    ) : null
                  }
                />
              </td>
            </tr>
          ))}
          </SmoothOrder>
        </tbody>
      </table>
    </div>
  );
}

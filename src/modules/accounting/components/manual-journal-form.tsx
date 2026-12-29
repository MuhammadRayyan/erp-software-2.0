"use client";

import { useMemo, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Trash2 } from "lucide-react";
import { Controller, useFieldArray, useWatch } from "react-hook-form";
import { useSaveForm } from "@/hooks/use-save-form";
import { DocumentFormFooter } from "@/components/document-form-footer";
import { DocumentGrid } from "@/components/documents/grid/document-grid";
import type { DocumentGridCellContext, DocumentGridColumnDef } from "@/components/documents/grid/document-grid-types";
import { FormError } from "@/components/form-error";
import { AutoGrowTextarea } from "@/components/ui/auto-grow-textarea";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { FieldError } from "@/components/ui/field-error";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormRevealField } from "@/components/ui/reveal-field";
import { formatMoney, getCurrencyMinorUnit } from "@/core/format";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { saveAnswer } from "@/lib/action-result";
import { cn } from "@/lib/cn";
import { applyServerFieldErrors, fieldErrorProps, focusFirstInvalidField } from "@/lib/form-errors";
import { currencyDecimalsError, parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { addMinor } from "../calculations/money";
import { saveManualJournalAction } from "../manual-journal-actions";
import type { JournalAccountOption } from "../services/manual-journal-service";
import { emptyJournalLine, manualJournalInputSchema, type ManualJournalInput, type ManualJournalIntent } from "../manual-journal-input";

type Line = ManualJournalInput["lines"][number];
type Option = { value: string; label: string; description?: string; disabled?: boolean; keywords?: string[] };

function lineColumns(accountOptions: Option[], projectOptions: Option[]): DocumentGridColumnDef<Line>[] {
  const error = (context: DocumentGridCellContext<Line>, field: keyof Line) =>
    context.errors?.lines?.[context.index]?.[field]?.message as string | undefined;
  const picker = (field: "accountId" | "projectId", label: string, options: Option[], context: DocumentGridCellContext<Line>) => (
    <div className="min-w-0">
      <Controller
        control={context.control}
        name={`lines.${context.index}.${field}`}
        render={({ field: input }) => (
          <Combobox
            ref={input.ref}
            size="sm"
            wrapLabel
            options={options}
            value={String(input.value ?? "")}
            onValueChange={input.onChange}
            allowClear={field === "projectId"}
            clearLabel="No project"
            placeholder={field === "projectId" ? "No project" : "Select account"}
            searchPlaceholder={`Search ${label}s…`}
            emptyText={`No ${label}s found.`}
            ariaLabel={`Line ${context.index + 1} ${label}`}
            ariaInvalid={Boolean(error(context, field))}
            dataGridRow={context.index}
            dataGridColId={field}
            onKeyDown={(event) => context.handleKeyDown(event, field)}
          />
        )}
      />
      <FieldError name={`lines.${context.index}.${field}`} message={error(context, field)} />
    </div>
  );
  const amount = (field: "debit" | "credit"): DocumentGridColumnDef<Line> => ({
    id: field,
    header: field === "debit" ? "Debit" : "Credit",
    width: 130,
    resizable: true,
    align: "right",
    renderCell: (context) => {
      const message = error(context, field) ?? currencyDecimalsError(context.line?.[field], context.minorUnit, context.currencyCode) ?? undefined;
      return (
        <div className="min-w-0">
          <Input
            data-grid-row={context.index}
            data-grid-col-id={field}
            inputMode="decimal"
            aria-label={`Line ${context.index + 1} ${field}`}
            aria-invalid={Boolean(message)}
            className="money h-8 w-full min-w-0 px-1.5 text-right text-xs"
            {...context.register(`lines.${context.index}.${field}`)}
            onKeyDown={(event) => context.handleKeyDown(event, field)}
          />
          <FieldError name={`lines.${context.index}.${field}`} message={message} />
        </div>
      );
    },
  });

  return [
    { id: "accountId", header: "Account", width: 200, resizable: true, renderCell: (context) => picker("accountId", "account", accountOptions, context) },
    {
      id: "description",
      header: "Description",
      width: 200,
      flex: true,
      resizable: true,
      renderCell: (context) => (
        <AutoGrowTextarea
          rows={1}
          aria-label={`Line ${context.index + 1} description`}
          data-grid-row={context.index}
          data-grid-col-id="description"
          watchValue={context.line?.description}
          className="min-h-8 w-full min-w-0 px-2 py-1.5 text-xs"
          {...context.register(`lines.${context.index}.description`)}
          onKeyDown={(event) => context.handleKeyDown(event, "description")}
        />
      ),
    },
    { id: "projectId", header: "Project", width: 140, resizable: true, isVisible: projectOptions.length > 0, renderCell: (context) => picker("projectId", "project", projectOptions, context) },
    amount("debit"),
    amount("credit"),
    {
      id: "actions",
      header: <span className="sr-only">Actions</span>,
      width: 36,
      align: "center",
      renderCell: ({ index, isFirstRow, isLastRow, removeLine }) => (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="mt-0.5 size-7 text-muted-foreground hover:bg-danger/10 hover:text-danger"
          aria-label={`Remove line ${index + 1}`}
          disabled={isFirstRow && isLastRow}
          onClick={() => removeLine(index)}
        >
          <Trash2 className="size-3.5" />
        </Button>
      ),
    },
  ];
}

function JournalTotals({ lines, currency }: { lines: ManualJournalInput["lines"]; currency: string }) {
  const minorUnit = getCurrencyMinorUnit(currency);
  const total = (field: "debit" | "credit") => addMinor(lines.map((line) => {
    try {
      return line?.[field] ? parseCurrencyAmountToMinor(line[field], minorUnit) : 0;
    } catch {
      return 0;
    }
  }));
  const debit = total("debit");
  const credit = total("credit");
  const row = (label: string, minor: number, className?: string) => (
    <div className={cn("flex justify-between gap-4", className)}>
      <dt>{label}</dt>
      <dd className="money whitespace-nowrap">{formatMoney(minor, currency)}</dd>
    </div>
  );
  return (
    <dl className="ml-auto w-full max-w-xs space-y-2 text-sm">
      {row("Total debit", debit)}
      {row("Total credit", credit)}
      {debit !== credit && row("Difference", Math.abs(debit - credit), "border-t border-border pt-2 font-semibold text-danger")}
    </dl>
  );
}

/** New and edit form of a journal entry, in the base currency. */
export function ManualJournalForm({ businessId, journalId, status = "draft", currency, accounts, projects, initial }: {
  businessId: string;
  journalId?: string;
  status?: "draft" | "posted";
  currency: string;
  accounts: JournalAccountOption[];
  projects: { id: string; code: string; name: string }[];
  initial: ManualJournalInput;
}) {
  const [serverError, setServerError] = useState("");
  const form = useSaveForm<ManualJournalInput>({ resolver: zodResolver(manualJournalInputSchema), defaultValues: initial });
  const { register, control, handleSubmit, setError, setValue, formState: { errors, isSubmitting } } = form;
  const { fields, append, remove } = useFieldArray({ control, name: "lines" });
  const lines = useWatch({ control, name: "lines" });
  const columns = useMemo(
    () => lineColumns(
      accounts.map(({ id, name, hint, keywords }) => ({ value: id, label: name, description: hint, disabled: Boolean(hint), keywords })),
      projects.map((project) => ({ value: project.id, label: `${project.code} — ${project.name}` })),
    ),
    [accounts, projects],
  );
  const listHref = `/b/${businessId}/accounting/journal`;

  const save = (intent: ManualJournalIntent) => handleSubmit(async (values) => {
    setServerError("");
    const result = await saveAnswer(saveManualJournalAction(businessId, journalId ?? null, values, intent));
    if (result?.fieldErrors) applyServerFieldErrors(setError, result.fieldErrors);
    if (result?.error) setServerError(result.error);
  }, focusFirstInvalidField);

  return (
    <form className="space-y-7" noValidate onSubmit={(event) => event.preventDefault()}>
      <UnfinishedBanner unfinished={form.unfinished} />
      {serverError && <FormError message={serverError} />}
      <section className="grid gap-5 border-b border-border pb-7 md:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor="date" required>Date</Label>
          <Input id="date" type="date" {...register("date")} {...fieldErrorProps("date", errors.date)} />
          <FieldError name="date" message={errors.date?.message} />
        </div>
        <div className="space-y-1.5 md:col-span-2">
          <Label htmlFor="narration">Description</Label>
          <Input id="narration" {...register("narration")} {...fieldErrorProps("narration", errors.narration)} />
          <FieldError name="narration" message={errors.narration?.message} />
        </div>
        <FormRevealField className="col-span-full" control={control} setValue={setValue} names={["reference"]} label="Reference" contentClassName={FIELD_WIDTH.md}>
          <Input id="reference" aria-label="Reference" {...register("reference")} {...fieldErrorProps("reference", errors.reference)} />
          <FieldError name="reference" message={errors.reference?.message} />
        </FormRevealField>
      </section>

      <section className="space-y-4">
        <DocumentGrid<Line>
          columns={columns}
          fields={fields}
          register={register}
          control={control}
          errors={errors}
          minorUnit={getCurrencyMinorUnit(currency)}
          currencyCode={currency}
          onAppend={() => append(emptyJournalLine, { shouldFocus: false })}
          onRemove={remove}
        />
        <JournalTotals lines={lines ?? []} currency={currency} />
      </section>

      <DocumentFormFooter cancelHref={journalId ? `${listHref}/${journalId}` : listHref}>
        {status === "posted" ? (
          <Button press permission={["save", "post"]} type="button" loading={isSubmitting} onClick={save("post")}>Save changes</Button>
        ) : (
          <>
            <Button press permission="save" type="button" variant="secondary" disabled={isSubmitting} onClick={save("draft")}>Save draft</Button>
            <Button press permission={["save", "post"]} type="button" loading={isSubmitting} onClick={save("post")}>Post</Button>
          </>
        )}
      </DocumentFormFooter>
    </form>
  );
}

"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTable } from "@tanstack/react-table";
import { Download, FileUp, Upload } from "lucide-react";
import { FormError } from "@/components/form-error";
import { ClientListPagination } from "@/components/list-pagination";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { clientListTableFeatures } from "@/components/ui/table-features";
import { Wizard } from "@/components/ui/wizard";
import { countLabel } from "@/core/format";
import { exportCsv } from "@/lib/export-csv";
import { toast } from "@/lib/toast";
import { uploadFile } from "@/lib/upload-file";
import {
  IMPORT_DEFINITIONS,
  IMPORT_TOO_LARGE,
  mappingProblem,
  MAX_IMPORT_BYTES,
  type ImportFile,
  type ImportMapping,
  type ImportResult,
  type ImportRow,
  type ImportType,
} from "./import-definitions";

/** Adds many records from a CSV file: choose it, match its columns, check its rows, import. */
export function CsvImportButton({ businessId, type }: { businessId: string; type: ImportType }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button permission={type === "opening_balances" ? "edit" : "create"} variant="secondary" onClick={() => setOpen(true)}>
        <Upload className="size-4" /> Import
      </Button>
      <DialogRoot open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] max-w-4xl overflow-y-auto p-0" aria-describedby={undefined}>
          <DialogTitle className="px-5 pt-5 sm:px-6">Import {IMPORT_DEFINITIONS[type].noun}</DialogTitle>
          <ImportSteps businessId={businessId} type={type} onClose={() => setOpen(false)} />
        </DialogContent>
      </DialogRoot>
    </>
  );
}

const STEPS = [{ key: "file", label: "File" }, { key: "columns", label: "Columns" }, { key: "check", label: "Check" }];
const TITLES = ["Choose a CSV file", "Match the columns", "Check the rows"];

function ImportSteps({ businessId, type, onClose }: { businessId: string; type: ImportType; onClose: () => void }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const { fields, noun, singular } = IMPORT_DEFINITIONS[type];
  const [step, setStep] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [columns, setColumns] = useState<ImportFile | null>(null);
  const [mapping, setMapping] = useState<ImportMapping>({});
  const [date, setDate] = useState("");
  const [units, setUnits] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  /** Sends the file and hands on the answer, or shows why there is none. */
  async function send<T>(chosen: File, extra: Record<string, string>, onDone: (answer: T) => void) {
    setPending(true);
    setError("");
    try {
      onDone(await uploadFile<T>(`/api/businesses/${businessId}/csv-import/${type}`, chosen, { maxBytes: MAX_IMPORT_BYTES, tooLarge: IMPORT_TOO_LARGE, fallbackError: "The file could not be read. Try again.", fields: extra }));
    } catch (cause) {
      // A file changed on disk after it was chosen can no longer be sent.
      setError(cause instanceof Error && !(cause instanceof TypeError) ? cause.message : "The file could not be sent. Choose it again.");
    } finally {
      setPending(false);
    }
  }

  const choose = (chosen: File) => send<ImportFile>(chosen, {}, (answer) => {
    setFile(chosen);
    setColumns(answer);
    setMapping(answer.mapping);
    setDate(answer.date ?? "");
    setUnits({});
    setStep(1);
  });

  function check(commit: boolean, chosenUnits = units) {
    const refused = mappingProblem(type, mapping);
    if (refused || !file) return setError(refused ?? "Choose a file.");
    if (type === "opening_balances" && !date) return setError("Choose the opening balances date.");
    void send<ImportResult>(file, { mapping: JSON.stringify(mapping), units: JSON.stringify(chosenUnits), date, ...(commit ? { commit: "1" } : {}) }, (answer) => {
      setPreview(answer);
      setStep(2);
      if (answer.imported) {
        toast.success(`${countLabel(answer.added, singular, noun)} added${answer.skipped ? `, ${countLabel(answer.skipped, "row")} skipped` : ""}`);
        router.refresh();
        onClose();
      } else if (commit) setError("Nothing was imported: something changed since the rows were checked.");
    });
  }

  function goBack() {
    setError("");
    setStep(step - 1);
  }

  return (
    <Wizard
      className="rounded-none border-0 bg-transparent shadow-none"
      steps={STEPS}
      current={step}
      progressLabel="Import progress"
      title={TITLES[step]}
      pending={pending}
      onCancel={onClose}
      onBack={step ? goBack : undefined}
      onNext={step === 1 ? () => check(false) : step === 2 ? () => check(true) : undefined}
      nextLabel={step === 2 ? `Import ${countLabel(preview?.added ?? 0, singular, noun)}` : "Continue"}
      nextDisabled={step === 2 && (!preview?.added || preview.problems > 0)}
    >
      {error && <FormError message={error} />}
      {step === 0 && (
        <div className="flex flex-wrap items-center justify-center gap-3 rounded-lg border border-dashed bg-surface py-12">
          <input
            ref={inputRef}
            type="file"
            accept=".csv,.txt,text/csv"
            aria-label="CSV file"
            className="sr-only"
            tabIndex={-1}
            onChange={(event) => {
              const chosen = event.target.files?.[0];
              event.target.value = "";
              if (chosen) void choose(chosen);
            }}
          />
          <Button onClick={() => inputRef.current?.click()} loading={pending}><FileUp className="size-4" /> Choose file</Button>
          <Button variant="ghost" onClick={() => exportCsv(`${noun.replace(/ /g, "-")}-template`, fields.filter((field) => !field.notInTemplate).map((field) => ({ header: field.label })), [])}>
            <Download className="size-4" /> Download template
          </Button>
        </div>
      )}
      {step === 1 && columns && (
        <div className="space-y-5">
          <p className="text-sm text-muted-foreground">{file?.name} · {countLabel(columns.rowCount, "row")}</p>
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {type === "opening_balances" && (
              <FormField label="Opening balances date" htmlFor="import-date" required>
                <Input id="import-date" type="date" value={date} onChange={(event) => setDate(event.target.value)} />
              </FormField>
            )}
            {fields.map((field) => (
              <FormField key={field.key} label={field.label} htmlFor={`import-${field.key}`} required={field.required}>
                <Select
                  searchable
                  id={`import-${field.key}`}
                  ariaLabel={field.label}
                  value={field.key in mapping ? String(mapping[field.key]) : ""}
                  onValueChange={(value) => setMapping((current) => {
                    const next = { ...current };
                    if (value === "") delete next[field.key];
                    else next[field.key] = Number(value);
                    return next;
                  })}
                  options={[{ value: "", label: "Not in the file" }, ...columns.headings.map((heading, index) => ({ value: String(index), label: heading || `Column ${index + 1}` }))]}
                />
              </FormField>
            ))}
          </div>
        </div>
      )}
      {step === 2 && preview?.units && (
        <div className="mb-4 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {preview.units.words.map((word, index) => (
            <FormField key={word} label={`Unit “${word}” is`} htmlFor={`import-unit-${index}`} required>
              <Select
                searchable
                id={`import-unit-${index}`}
                ariaLabel={`Unit ${word}`}
                value={units[word] ?? ""}
                disabled={pending}
                onValueChange={(value) => {
                  const next = { ...units, [word]: value };
                  setUnits(next);
                  check(false, next);
                }}
                options={[{ value: "", label: "Choose unit" }, ...preview.units!.options]}
              />
            </FormField>
          ))}
        </div>
      )}
      {step === 2 && preview && <Preview type={type} mapping={mapping} preview={preview} />}
    </Wizard>
  );
}

const RESULTS = {
  problem: { label: "Problem", tone: "danger", order: 0 },
  skip: { label: "Skipped", tone: "warning", order: 1 },
  add: { label: "To add", tone: "success", order: 2 },
} as const;

/** Every row with what happens to it, those with a problem first. */
function Preview({ type, mapping, preview }: { type: ImportType; mapping: ImportMapping; preview: ImportResult }) {
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 25 });
  const rows = useMemo(() => preview.rows.map((row) => ({ ...row, id: row.row })).sort((a, b) => RESULTS[a.result].order - RESULTS[b.result].order || a.row - b.row), [preview]);
  const columns: any[] = useMemo(() => [
    { id: "row", header: "Row", meta: { className: "tabular text-muted-foreground" }, cell: ({ row }: { row: { original: ImportRow } }) => row.original.row },
    { id: "result", header: "Result", cell: ({ row }: { row: { original: ImportRow } }) => <Badge tone={RESULTS[row.original.result].tone}>{RESULTS[row.original.result].label}</Badge> },
    ...(preview.problems || preview.skipped ? [{ id: "notes", header: "Reason", meta: { wrap: true, className: "min-w-72" }, cell: ({ row }: { row: { original: ImportRow } }) => row.original.notes.map((note) => <p key={note}>{note}</p>) }] : []),
    ...IMPORT_DEFINITIONS[type].fields.filter((field) => field.key in mapping).map((field) => ({ id: field.key, header: field.label, meta: { className: "max-w-56" }, cell: ({ row }: { row: { original: ImportRow } }) => row.original.cells[field.key] || "—" })),
  ].map((column) => ({ ...column, enableSorting: false })), [type, mapping, preview]);
  const table = useTable({ features: clientListTableFeatures, data: rows as any[], columns, state: { pagination } });
  const { noun, singular } = IMPORT_DEFINITIONS[type];

  return (
    <div className="space-y-4">
      {preview.problems > 0
        ? <Callout tone="danger" role="alert">{countLabel(preview.problems, "row")} to correct{preview.units ? "" : " in the file"}. Nothing is imported until every row is right.</Callout>
        : <Callout tone={preview.added ? "success" : "warning"} role="status">{preview.added ? countLabel(preview.added, singular, noun) : "Nothing"} to add{preview.skipped ? `, ${countLabel(preview.skipped, "row")} skipped` : ""}.{preview.note ? ` ${preview.note}` : ""}</Callout>}
      <ListTableCard>
        <DataTable table={table} framed={false} density="compact" />
        <ClientListPagination
          info={{ total: rows.length, page: pagination.pageIndex + 1, pageSize: pagination.pageSize, totalPages: Math.ceil(rows.length / pagination.pageSize) }}
          onPageChange={(page) => setPagination((current) => ({ ...current, pageIndex: page - 1 }))}
          onPageSizeChange={(pageSize) => setPagination({ pageIndex: 0, pageSize })}
        />
      </ListTableCard>
    </div>
  );
}

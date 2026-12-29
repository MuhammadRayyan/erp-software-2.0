"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FileUp } from "lucide-react";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { Wizard } from "@/components/ui/wizard";
import { countLabel, formatDate, formatMoney } from "@/core/format";
import { cn } from "@/lib/cn";
import { decodeCsv } from "@/lib/csv-utils";
import { saveAnswer } from "@/lib/action-result";
import { importStatementAction, previewStatementAction } from "./actions";
import { statementFileProblem, type StatementMapping, type StatementPreview } from "./statement-file";

const STEPS = [{ key: "file", label: "File" }, { key: "columns", label: "Columns" }, { key: "check", label: "Check" }];
const TITLES = ["Choose a CSV file", "Match the columns", "Check the lines"];
const FIELDS: { key: Exclude<keyof StatementMapping, "dateOrder">; label: string; required?: boolean }[] = [
  { key: "date", label: "Date", required: true },
  { key: "description", label: "Description", required: true },
  { key: "reference", label: "Reference" },
  { key: "amount", label: "Amount" },
  { key: "direction", label: "Debit or credit" },
  { key: "debit", label: "Money out" },
  { key: "credit", label: "Money in" },
  { key: "balance", label: "Balance" },
  { key: "valueDate", label: "Value date" },
  { key: "externalId", label: "Bank’s transaction ID" },
];

/** One amount column, or one for money in and one for money out: choosing the one clears the other. */
function choose(mapping: StatementMapping, key: (typeof FIELDS)[number]["key"], value: string): StatementMapping {
  const next = { ...mapping, [key]: value };
  if (value && (key === "amount" || key === "direction")) return { ...next, debit: "", credit: "" };
  if (value && (key === "debit" || key === "credit")) return { ...next, amount: "", direction: "" };
  return next;
}

export function StatementImportWizard({ businessId, accountId, currency }: { businessId: string; accountId: string; currency: string }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState(0);
  const [file, setFile] = useState({ name: "", text: "" });
  const [preview, setPreview] = useState<StatementPreview | null>(null);
  const [mapping, setMapping] = useState<StatementMapping | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function read(source: { name: string; text: string }, columns?: StatementMapping) {
    setPending(true);
    setError("");
    const answer = await saveAnswer(previewStatementAction(businessId, accountId, source.name, source.text, columns));
    setPending(false);
    if (!answer.preview) return setError(answer.error ?? "The file could not be read.");
    setFile(source);
    setPreview(answer.preview);
    setMapping(answer.preview.mapping);
    setStep(answer.preview.chooseColumns ? 1 : 2);
  }

  async function chooseFile(chosen: File) {
    const problem = statementFileProblem(chosen.name, chosen.size);
    if (problem) return setError(problem);
    try {
      await read({ name: chosen.name, text: decodeCsv(new Uint8Array(await chosen.arrayBuffer())) });
    } catch {
      setError("The file could not be read. Choose it again.");
    }
  }

  function check() {
    if (!mapping) return;
    if (!mapping.date || !mapping.description || !(mapping.amount || (mapping.debit && mapping.credit))) {
      return setError("Choose the date, the description and the amount, or both money in and money out.");
    }
    const used = FIELDS.map(({ key }) => mapping[key]).filter(Boolean);
    if (new Set(used).size !== used.length) return setError("Each column can only be used once.");
    void read(file, mapping);
  }

  async function importLines() {
    if (!mapping) return;
    setPending(true);
    setError("");
    const answer = await saveAnswer(importStatementAction(businessId, accountId, file.name, file.text, mapping));
    if (answer.error) {
      setPending(false);
      return setError(answer.error);
    }
    const notice = `${countLabel(answer.importedCount ?? 0, "line")} imported`;
    router.replace(`/b/${businessId}/banking/accounts/${accountId}?section=imported&notice=${encodeURIComponent(notice)}`);
  }

  const unanswered = Boolean(preview?.dateQuestion && !mapping?.dateOrder);

  return (
    <Wizard
      steps={STEPS}
      current={step}
      progressLabel="Import progress"
      title={TITLES[step]}
      pending={pending}
      onBack={step ? () => { setError(""); setStep(step - 1); } : undefined}
      onNext={step === 1 ? check : step === 2 ? importLines : undefined}
      nextLabel={step === 2 ? `Import ${countLabel(preview?.newCount ?? 0, "line")}` : "Continue"}
      nextDisabled={step === 2 && (!preview?.newCount || Boolean(preview.problem) || unanswered)}
    >
      {error && <FormError message={error} />}
      {step === 0 && (
        <div className="flex justify-center rounded-lg border border-dashed border-border-strong bg-surface py-12">
          <input
            ref={inputRef}
            type="file"
            // Excel files can be chosen, or whoever has one would never read what to do with it.
            accept=".csv,text/csv,.xls,.xlsx"
            aria-label="CSV file"
            className="sr-only"
            tabIndex={-1}
            onChange={(event) => {
              const chosen = event.target.files?.[0];
              event.target.value = "";
              if (chosen) void chooseFile(chosen);
            }}
          />
          <Button onClick={() => inputRef.current?.click()} loading={pending}><FileUp className="size-4" /> Choose file</Button>
        </div>
      )}
      {step === 1 && preview && mapping && (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {FIELDS.map(({ key, label, required }) => (
            <FormField key={key} label={label} htmlFor={`statement-${key}`} required={required}>
              <Select
                searchable
                id={`statement-${key}`}
                ariaLabel={label}
                value={mapping[key]}
                onValueChange={(value) => setMapping(choose(mapping, key, value))}
                options={[{ value: "", label: "Not used" }, ...preview.columns.map(({ name, example }) => ({ value: name, label: example ? `${name} (${example})` : name }))]}
              />
            </FormField>
          ))}
        </div>
      )}
      {step === 2 && preview && mapping && (
        <div className="space-y-5">
          {preview.problem && <FormError message={preview.problem} />}
          {preview.dateQuestion && (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span className="font-medium">{preview.dateQuestion.text} is</span>
              <SegmentedControl
                ariaLabel={`Which day is ${preview.dateQuestion.text}?`}
                size="md"
                value={mapping.dateOrder || null}
                onValueChange={(dateOrder) => { if (!pending) void read(file, { ...mapping, dateOrder }); }}
                options={[{ value: "dmy", label: preview.dateQuestion.dmy }, { value: "mdy", label: preview.dateQuestion.mdy }]}
              />
            </div>
          )}
          <Lines preview={preview} currency={currency} />
        </div>
      )}
    </Wizard>
  );
}

/** What would be imported, as the app read it, and what would not. */
function Lines({ preview, currency }: { preview: StatementPreview; currency: string }) {
  const { lines, newCount, leftOut, leftOutCount, balance } = preview;
  const money = (minor: number) => formatMoney(minor, currency);
  const figures = [
    { label: "New lines", value: String(newCount) },
    { label: "Money in", value: money(preview.moneyInMinor) },
    { label: "Money out", value: money(preview.moneyOutMinor) },
    ...(balance ? [{ label: "Balance before", value: money(balance.openingMinor) }, { label: "Balance after", value: money(balance.closingMinor) }] : []),
  ];
  return (
    <>
      <dl className="flex flex-wrap gap-x-8 gap-y-3">
        {figures.map(({ label, value }) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="money mt-0.5 text-sm font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      {leftOutCount > 0 && (
        <section aria-label="Left out">
          <h3 className="mb-2 text-sm font-semibold">Left out: {countLabel(leftOutCount, "row")}</h3>
          <div className="data-panel max-h-60 overflow-y-auto">
            <table className="data-table min-w-table-sm">
              <thead><tr><th>Row</th><th>In the file</th><th>Why</th></tr></thead>
              <tbody>
                {leftOut.map((item) => (
                  <tr key={item.row} className={cn(item.wrong && "text-danger")}>
                    <td className="tabular">{item.row}</td>
                    <td className="col-wrap">{item.text}</td>
                    <td className="col-wrap">{item.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {leftOutCount > leftOut.length && <p className="mt-1.5 text-xs text-muted-foreground">The first {leftOut.length} of {leftOutCount}</p>}
        </section>
      )}
      {lines.length > 0 && (
        <section aria-label="New lines">
          <h3 className="mb-2 text-sm font-semibold">New lines</h3>
          <div className="data-panel">
            <table className="data-table phone-rows min-w-table-md">
              <thead><tr><th>Date</th><th>Description</th><th className="text-right!">Money in</th><th className="text-right!">Money out</th></tr></thead>
              <tbody>
                {lines.map((line) => (
                  <tr key={line.row}>
                    <td data-place="detail" className="whitespace-nowrap">{formatDate(line.transactionDate)}</td>
                    <td data-place="name" className="col-name"><div className="line-clamp-2">{line.description}</div>{line.reference && line.reference !== line.description ? <div className="truncate text-xs text-muted-foreground">{line.reference}</div> : null}</td>
                    <td data-place={line.amountMinor > 0 ? "amount" : undefined} className="money text-right text-success">{line.amountMinor > 0 ? money(line.amountMinor) : ""}</td>
                    <td data-place={line.amountMinor < 0 ? "amount" : undefined} className="money text-right">{line.amountMinor < 0 ? <><span className="sm:hidden">− </span>{money(-line.amountMinor)}</> : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {newCount > lines.length && <p className="mt-1.5 text-xs text-muted-foreground">The first {lines.length} of {newCount}</p>}
        </section>
      )}
    </>
  );
}
